/** @file Move a single planned assignment with the same calendar and drag semantics. */
import type { Editor } from "./editor";
import { isoDay } from "./date-field";
import { element, run, status } from "./elements";
import { calendarDay, text } from "./labels";
import { button, change, commit, dateForm, node, shortcut } from "./week-controls";
import { groupDrag } from "./planner-drag";
import { moveIntent, movedPlan } from "./planner";
import type { Card } from "./week-days";

/** Exact source, destination and revision for one undo per window. */
interface LastMove {
  source: Card;
  destination: string;
  revision: number;
}

const moves = new WeakMap<Editor, LastMove>();

/**
 * Make a point move or a first assignment for a deadline-only card.
 * @param card - Exact card where the command started.
 * @param to - Chosen ISO day.
 * @returns One host intent.
 */
function command(card: Card, to: string) {
  if (!card.planned) return change(card.occurrence, "plan", to);
  return { kind: "move", taskId: card.task.id, occurrenceId: card.occurrence.id, from: card.day, to };
}

/**
 * Offer an inverse only when the exact revision is still current.
 * @param editor - Active workspace.
 * @param host - Week toolbar.
 */
export function undo(editor: Editor, host: HTMLElement): void {
  const last = moves.get(editor);
  if (!last || last.revision !== editor.drafts.data.revision) return;
  const { source, destination } = last;
  const control = button(
    text("weekUndo"),
    () =>
      run(async () => {
        const inverse = source.occurrence.planned.includes(destination)
          ? change(source.occurrence, "plan", source.day)
          : command({ ...source, day: destination }, source.day);
        await commit(editor, inverse);
        moves.delete(editor);
        editor.calendar.anchor = source.day;
        editor.paint();
        status(text("weekRestored"));
      }),
    "week-undo",
  );
  host.append(control);
  shortcut(element("week"), control);
}

/**
 * Follow the moved plan without changing the saved weekend filter.
 * @param editor - Active workspace.
 * @param source - Original card.
 * @param destination - Selected ISO date.
 * @param revision - Acknowledged repository revision.
 */
function moved(editor: Editor, source: Card, destination: string, revision: number): void {
  if (source.planned && source.day !== destination) {
    if (editor.drafts.data.workflows?.planner) {
      queueMicrotask(() =>
        status(text(source.occurrence.planned.includes(destination) ? "weekMerged" : "weekMoved")),
      );
      return movedPlan(editor, revision, destination);
    }
    moves.set(editor, { source, destination, revision });
  }
  editor.calendar.anchor = destination;
  editor.calendar.card = undefined;
}

/**
 * Show a calendar for a specific plan. Deadline-only cards can only create a plan.
 * @param editor - Active workspace.
 * @param source - Card currently being edited.
 * @param panel - Inline calendar next to the grid.
 */
function inlineDate(editor: Editor, source: Card, panel: HTMLElement): void {
  panel.className = "week-panel";
  const what = source.planned ? "weekMove" : "weekPlan";
  panel.append(
    node(
      "strong",
      text("weekPick", { action: text(what), title: source.task.title, day: calendarDay(source.day) }),
    ),
  );
  if (source.occurrence.due)
    panel.append(node("small", text("weekKeepsDeadline", { day: calendarDay(source.occurrence.due) })));
  const form = dateForm(
    panel,
    "week-card-date",
    source.planned ? "moveTo" : "plan",
    what,
    calendarDay(source.day),
  );
  form.append(
    button(text("cancel"), () => {
      editor.drafts.discard(form.id, key);
      editor.calendar.card = undefined;
      editor.paint();
    }),
  );
  const key = [source.occurrence.id, source.day, what].join("-");
  let target = "";
  editor.drafts.bind(
    form.id,
    key,
    (v) => {
      target = isoDay(v["week-card-date"]);
      if (source.planned && editor.drafts.data.workflows?.planner) return moveIntent([source], target);
      return command(source, target);
    },
    (saved) => moved(editor, source, target, saved.revision),
    () => editor.paint(),
  );
}

/**
 * Keep a stale draft visible if the source moved or changed roles elsewhere.
 * @param editor - Current workspace.
 * @param cards - Visible candidates on the selected day.
 * @param panel - Region above the grid.
 */
export function cardEditor(editor: Editor, cards: Card[], panel: HTMLElement): void {
  const { occurrence, card } = editor.calendar;
  if (!occurrence || !card) return;
  const item = cards.find((row) => row.occurrence.id === occurrence);
  const form = "week-card-date-form";
  const key = [occurrence, card, item?.planned ? "weekMove" : "weekPlan"].join("-");
  if (item && editor.drafts.hasDraft(form, key)) {
    inlineDate(editor, item, panel);
    return;
  }
  const keys = ["weekMove", "weekPlan"].map((kind) => [occurrence, card, kind].join("-"));
  const stale = keys.find((owner) => editor.drafts.hasDraft(form, owner));
  if (!stale) {
    if (item) inlineDate(editor, item, panel);
    return;
  }
  const draft = editor.drafts.snapshot().forms[form + ":" + stale];
  const value = draft.fields["week-card-date"];
  panel.className = "week-panel";
  const warning = node("p", text("weekReview", { day: calendarDay(card), value }));
  warning.id = "week-card-date";
  warning.tabIndex = -1;
  panel.append(
    warning,
    button(
      text("weekDiscard"),
      () => {
        editor.drafts.discard(form, stale);
        editor.calendar.card = undefined;
        editor.paint();
      },
      "week-discard",
    ),
  );
}

/**
 * Restrict drag acceptance to a planned card from this rendered grid.
 * @param editor - Current workspace.
 * @returns Per-grid drag and drop handlers.
 */
export function drag(editor: Editor) {
  if (editor.drafts.data.writable && editor.drafts.data.workflows?.planner) return groupDrag(editor);
  let source: Card | undefined;
  /** Clear a local drag even when cancelled outside its source day. */
  function reset(): void {
    source = undefined;
    element("week")
      .querySelectorAll(".week-over")
      .forEach((node) => node.classList.remove("week-over"));
  }
  /**
   * Make only the actual planned cards draggable.
   * @param node - Card element.
   * @param card - Saved source.
   */
  function start(node: HTMLElement, card: Card): void {
    node.draggable = true;
    node.ondragstart = (event) => {
      source = card;
      event.dataTransfer?.setData("text/plain", "daymark-plan");
    };
    node.ondragend = reset;
  }
  /**
   * Accept a local assignment on the entire date column or the next Monday target.
   * @param target - Drop area.
   * @param day - ISO destination.
   */
  function drop(target: HTMLElement, day: string): void {
    target.ondragover = (event) => {
      if (!source) return;
      event.preventDefault();
      target.classList.add("week-over");
    };
    target.ondragleave = () => target.classList.remove("week-over");
    target.ondrop = (event) => {
      event.preventDefault();
      const card = source;
      reset();
      if (!card || card.day === day) return;
      return run(async () => {
        const result = await commit(editor, command(card, day));
        moved(editor, card, day, result.revision);
        editor.paint();
        status(text(card.occurrence.planned.includes(day) ? "weekMerged" : "weekMoved"));
      });
    };
  }
  return { start, drop };
}
