/** @file Move a whole selection in one write and identify its precise history entry. */
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { text } from "./labels";
import { undo } from "./timeline";
import { button, commit, shortcut } from "./week-controls";
import { offset, type Card } from "./week-days";

declare module "./bridge" {
  /** A v4 host advertises its maximum number of planned assignments per write. */
  interface Workflows {
    planner?: { limit: number };
  }
}

/** Remember this window's revision even if a different writer moves another selection. */
const local = new WeakMap<Editor, number>();

/**
 * Follow the moved plan, including across hidden weekends.
 * @param editor - Active workspace.
 * @param revision - Acknowledged move revision.
 * @param to - Chosen date.
 */
export function movedPlan(editor: Editor, revision: number, to: string): void {
  local.set(editor, revision);
  editor.calendar.anchor = to;
  editor.calendar.card = undefined;
  if ([0, 6].includes(new Date(to).getUTCDay())) editor.calendar.workdays = false;
}

/**
 * A drop uses one date. Shift commands advance each selected day independently.
 * @param day - Original assigned day.
 * @param target - ISO date or shift command.
 * @returns ISO date, empty outside supported years.
 */
function destination(day: string, target: string): string {
  if (target === "day") return offset(day, 1);
  if (target !== "workday") return target;
  const weekday = new Date(day).getUTCDay();
  return offset(day, weekday >= 5 ? 8 - weekday : 1);
}

/**
 * Send only occurrence identity and assignment changes, never an edited occurrence snapshot.
 * @param cards - Selection from the same grid.
 * @param target - Explicit date or relative shift.
 * @returns Versioned workflow payload before the host envelope.
 */
export function moveIntent(cards: Card[], target: string) {
  const destinations = cards.map(({ task, occurrence, day }) => ({
    taskId: task.id,
    occurrenceId: occurrence.id,
    from: day,
    to: destination(day, target),
  }));
  return { kind: "workflow", feature: "planner", edit: { kind: "move", destinations } };
}

/**
 * A destination shared by two selected plans, or with an unselected plan, collapses to one.
 * @param cards - Original cards in request order.
 * @param edit - Corresponding move set.
 * @returns Whether one or more plans will merge.
 */
function merged(cards: Card[], edit: ReturnType<typeof moveIntent>["edit"]): boolean {
  const selected = new Set(cards.map((row) => row.occurrence.id + row.day));
  const targets = new Set<string>();
  return edit.destinations.some(({ occurrenceId, to }, index) => {
    const key = occurrenceId + to;
    if (targets.has(key)) return true;
    targets.add(key);
    return !selected.has(key) && cards[index].occurrence.planned.includes(to);
  });
}

/**
 * Repaint only after the complete gesture commits. The host checks revision and each source.
 * @param editor - Current editor.
 * @param cards - Selected assignments.
 * @param target - Relative command or single drop day.
 */
export function move(editor: Editor, cards: Card[], target: string): void {
  const limit = editor.drafts.data.workflows!.planner!.limit;
  if (cards.length > limit) return status(text("plannerLimit", { count: limit }), true);
  const intent = moveIntent(cards, target);
  const { destinations } = intent.edit;
  if (destinations.some((row) => !row.to)) return status(text("plannerRange"), true);
  if (destinations.every((row) => row.from === row.to)) return;
  const collision = merged(cards, intent.edit);
  void run(async () => {
    const result = await commit(editor, intent);
    const day = destinations[0].to;
    movedPlan(editor, result.revision, day);
    editor.paint("week-select-" + day);
    const single = collision ? "weekMerged" : "weekMoved";
    const multiple = collision ? "plannerMerged" : "plannerMoved";
    status(text(cards.length === 1 ? single : multiple, { count: cards.length }));
  });
}

/**
 * Reuse the transaction journal after a restart. Undo checks all affected rows again.
 * @param editor - Currently mounted tab.
 */
export function mount(editor: Editor): void {
  const { workflows, writable } = editor.drafts.data;
  if (!workflows?.planner || !writable || editor.view !== "week") return;
  const state = workflows.timeline;
  const moves = state?.events.filter(
    (event) =>
      event.action === "planner.move" &&
      !event.undone &&
      (!state.device || event.device === state.device),
  );
  const last = moves?.find((event) => event.revision === local.get(editor)) ?? moves?.[0];
  if (!last) return;
  const control = button(text("weekUndo"), () => undo(editor, last.revision), "week-undo");
  element("week").querySelector(".week-subhead")!.append(control);
  shortcut(element("week"), control);
}
