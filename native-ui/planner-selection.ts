/** @file Selection remains local to one visible week and never includes deadline-only cards. */
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { element, status } from "./elements";
import { calendarDay, text } from "./labels";
import { move } from "./planner";
import { icon } from "./symbol";
import { button, dateForm, inputValue, node } from "./week-controls";
import type { Card } from "./week-days";

/** DOM identities distinguish two assignments belonging to the very same occurrence. */
type Selection = Set<HTMLElement>;

/**
 * Track overlaps in screen coordinates, even when starting from below or to the right.
 * @param grid - Current scrollable grid.
 * @param items - Selectable cards.
 * @param read - Current selection.
 * @param show - Apply highlighting and report the new count.
 * @returns Cancellation function shared with the keyboard handler.
 */
function rectangle(
  grid: HTMLElement,
  items: Map<HTMLElement, Card>,
  read: () => Selection,
  show: (set: Selection) => void,
) {
  const box = node("div", "", "planner-box");
  let start: PointerEvent | undefined;
  let initial: Selection;
  let keep: Selection;
  /** End a gesture without retaining listeners or a partial rectangle. */
  function stop(): void {
    box.remove();
    start = undefined;
  }
  grid.onpointerdown = (event) => {
    if (start || event.button !== 0 || event.pointerType === "touch") return;
    if (!(event.target as Element).matches(".week-column,.week-grid,.week-dayhead")) return;
    event.preventDefault();
    grid.focus({ preventScroll: true });
    grid.setPointerCapture?.(event.pointerId);
    start = event;
    initial = read();
    keep = event.shiftKey || event.metaKey || event.ctrlKey ? initial : new Set();
    show(keep);
  };
  grid.onpointermove = (event) => {
    if (!start || start.pointerId !== event.pointerId) return;
    const left = Math.min(start.clientX, event.clientX);
    const top = Math.min(start.clientY, event.clientY);
    const right = Math.max(start.clientX, event.clientX);
    const bottom = Math.max(start.clientY, event.clientY);
    Object.assign(box.style, {
      left: left + "px",
      top: top + "px",
      width: right - left + "px",
      height: bottom - top + "px",
    });
    grid.closest("main")!.append(box);
    const next = new Set(keep);
    for (const item of items.keys()) {
      const bounds = item.getBoundingClientRect();
      if (bounds.left < right && bounds.right > left && bounds.top < bottom && bounds.bottom > top)
        next.add(item);
    }
    show(next);
  };
  grid.onpointerup = stop;
  grid.onpointercancel = () => {
    if (start) show(initial);
    stop();
  };
  return stop;
}

/**
 * Offer both relative shifts and a common destination via ordinary keyboard controls.
 * @param editor - Current workspace.
 * @param grid - Weekly spread.
 * @param selected - Current assignment list.
 * @param clear - Reset the selection.
 * @returns Toolbar with live selection count.
 */
function toolbar(
  editor: Editor,
  grid: HTMLElement,
  selected: () => Card[],
  clear: () => void,
): HTMLElement {
  const tools = node("div", "", "planner-tools");
  const count = node("strong");
  count.setAttribute("role", "status");
  tools.hidden = true;
  grid.after(tools);
  tools.append(
    count,
    button(text("plannerDay"), () => move(editor, selected(), "day"), "planner-day"),
    button(text("plannerWorkday"), () => move(editor, selected(), "workday"), "planner-workday"),
  );
  const form = dateForm(tools, "planner-date", "plannerMove", "weekMove");
  form.onsubmit = (event) => {
    event.preventDefault();
    try {
      move(editor, selected(), isoDay(inputValue("planner-date")));
    } catch {
      status(text("invalid_date"), true);
      element("planner-date").focus();
    }
  };
  tools.append(button(text("plannerClear"), clear, "planner-clear"));
  return tools;
}

/**
 * Collect planned cards as they are rendered. A new snapshot starts with no selection.
 * @param editor - Editor owning this grid.
 * @param cancel - Abort any week preview on Escape.
 * @returns Selection handlers for draggable cards.
 */
export function selection(editor: Editor, cancel: () => void) {
  const grid = element("week-grid");
  const items = new Map<HTMLElement, Card>();
  let current: Selection = new Set();
  const tools = toolbar(editor, grid, () => Array.from(current, (item) => items.get(item)!), clear);
  const stop = rectangle(grid, items, () => current, show);
  /** Reset transient state without altering a stored date or field. */
  function clear(): void {
    stop();
    cancel();
    show(new Set());
    grid.focus({ preventScroll: true });
  }
  element("week").addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (current.size || document.querySelector(".planner-box"))) clear();
  });
  /**
   * Update both assistive and visual selection state.
   * @param next - Planned assignments to highlight.
   */
  function show(next: Selection): void {
    for (const item of new Set([...current, ...next])) {
      item.classList.toggle("planner-selected", next.has(item));
      item.querySelector(".planner-select")!.setAttribute("aria-pressed", String(next.has(item)));
    }
    current = next;
    tools.hidden = !next.size;
    tools.querySelector("strong")!.textContent = text("plannerCount", { count: next.size });
  }
  /**
   * Add a native button usable with either Space or Enter.
   * @param item - Rendered card.
   * @param card - Its exact plan.
   */
  function register(item: HTMLElement, card: Card): void {
    items.set(item, card);
    const select = button(
      text("plannerSelect", { name: card.task.title, day: calendarDay(card.day) }),
      () => {
        const next = new Set(current);
        if (!next.delete(item)) next.add(item);
        show(next);
      },
    );
    select.className = "planner-select";
    select.setAttribute("aria-pressed", "false");
    icon(select, "M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M8 12l3 3 5-6");
    item.querySelector(".week-card-controls")!.prepend(select);
  }
  /**
   * Drag the whole selection only when the gesture started on a highlighted plan.
   * @param item - Source element.
   * @returns Assignments owned by this gesture.
   */
  function begin(item: HTMLElement): Card[] {
    if (!current.has(item)) show(new Set([item]));
    return Array.from(current, (node) => items.get(node)!);
  }
  return { register, begin, clear };
}
