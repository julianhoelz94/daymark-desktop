/** @file Keep source nodes mounted across drag previews so native drags remain valid. */
import type { Editor } from "./editor";
import { element, status } from "./elements";
import { calendarDay, text } from "./labels";
import { move } from "./planner";
import { selection } from "./planner-selection";
import { node } from "./week-controls";
import { offset, type Card } from "./week-days";

/**
 * Hover one arrow to preview another week without navigating or discarding selection.
 * @param grid - Current grid with the original cards.
 * @param active - Whether this week owns a live drag.
 * @param drop - Attach a destination for one day.
 * @returns Function to restore the mounted calendar when the gesture ends.
 */
function preview(
  grid: HTMLElement,
  active: () => boolean,
  drop: (target: HTMLElement, day: string) => void,
) {
  let distance = 0;
  let over = "";
  let pending: number | undefined;
  /** Restore the original cards without replacing the drag source. */
  function clear(): void {
    window.clearTimeout(pending);
    grid.querySelectorAll(".planner-target").forEach((target) => target.remove());
    distance = 0;
    over = "";
  }
  for (const [id, delta] of [
    ["week-previous", -7],
    ["week-next", 7],
  ] as const) {
    const arrow = element(id);
    /** A brief dwell distinguishes deliberate paging from crossing an arrow in either direction. */
    function advance(): void {
      const days = Array.from(grid.querySelectorAll<HTMLElement>(".week-column"));
      if (!offset(days[0].dataset.day!, distance + delta)) return;
      distance += delta;
      grid.querySelectorAll(".planner-target").forEach((target) => target.remove());
      for (const column of days) {
        const date = offset(column.dataset.day!, distance);
        const area = node("div", calendarDay(date), "planner-target");
        if (date) {
          area.dataset.day = date;
          drop(area, date);
        }
        column.append(area);
      }
    }
    arrow.ondragenter = arrow.ondragover = (event) => {
      if (!active()) return;
      event.preventDefault();
      if (over === id) return;
      window.clearTimeout(pending);
      over = id;
      pending = window.setTimeout(advance, 200);
    };
    arrow.ondragleave = (event) => {
      if (over !== id || arrow.contains(event.relatedTarget as Node | null)) return;
      window.clearTimeout(pending);
      over = "";
    };
  }
  return clear;
}

/**
 * Coordinate local native drag events with keyboard and pointer selections.
 * @param editor - Editor owning this rendered week and revision.
 * @returns Handlers for planned cards and their possible destinations.
 */
export function groupDrag(editor: Editor) {
  const grid = element("week-grid");
  const revision = editor.drafts.data.revision;
  let plans: Card[] = [];
  const controls = "button,summary,input,select,textarea";
  const cancel = preview(grid, () => !!plans.length, drop);
  const selected = selection(editor, reset);

  /** Drop all transient targets before navigation or after a cancelled drag. */
  function reset(): void {
    if (plans.length) status("");
    plans = [];
    cancel();
    element("week")
      .querySelectorAll(".week-over")
      .forEach((target) => target.classList.remove("week-over"));
  }

  /**
   * Only a planned assignment can be a source. No private text enters the drag clipboard.
   * @param item - Desktop card.
   * @param card - Saved plan.
   */
  function start(item: HTMLElement, card: Card): void {
    selected.register(item, card);
    item.draggable = true;
    let blocked = false;
    item.addEventListener("pointerdown", (event) => {
      blocked = !!(event.target as Element).closest(controls);
    });
    item.ondragstart = (event) => {
      if (blocked || (event.target as Element).closest(controls)) {
        event.preventDefault();
        return;
      }
      plans = selected.begin(item);
      event.dataTransfer?.setData("text/plain", "daymark-plan");
    };
    item.ondragend = () => {
      if (plans.length) selected.clear();
    };
  }

  /**
   * Display the proposed common date before committing the one group.
   * @param target - A day, next Monday or another week's preview.
   * @param day - Proposed destination for all selected plans.
   */
  function drop(target: HTMLElement, day: string): void {
    target.ondragenter = target.ondragover = (event) => {
      if (!plans.length) return;
      event.stopPropagation();
      event.preventDefault();
      target.classList.add("week-over");
      status(text("plannerTarget", { count: plans.length, day: calendarDay(day) }));
    };
    target.ondragleave = () => target.classList.remove("week-over");
    target.ondrop = (event) => {
      event.stopPropagation();
      event.preventDefault();
      const cards = target.isConnected ? plans : [];
      reset();
      if (!cards.length || !grid.isConnected) return;
      if (revision !== editor.drafts.data.revision) return status(text("outdatedView"), true);
      move(editor, cards, day);
    };
  }
  return { start, drop };
}
