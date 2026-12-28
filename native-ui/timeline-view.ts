/** @file On-demand history pages and before, after and current values for a checked restore. */
import type { Editor } from "./editor";
import { command, dialog, inspectTimeline, save } from "./features";
import { run, status } from "./elements";
import { dateTime, errorMessage, text } from "./labels";
import type { HistoryEvent, Timeline } from "./timeline";
import { hasDrafts } from "./tabs";

/**
 * Refuse to replace an editor whose form or staged image still needs attention.
 * @param editor - Active workspace.
 * @returns Whether it is safe to continue.
 */
export function ready(editor: Editor): boolean {
  if (!hasDrafts(editor)) return true;
  status(text("timelineDraft"), true);
  return false;
}

/**
 * Reverse one durable command, including all cards of a planner batch.
 * @param editor - Owning window.
 * @param revision - Revision originally assigned to the command.
 */
export function undo(editor: Editor, revision: number): void {
  correct(editor, undefined, { kind: "undo", revision });
}

/** Only scalar columns are returned by the native history reader. */
type Row = Record<string, string | number | null> | null;

/** The comparison shows only fields changed by the action. */
interface Difference {
  entity: string;
  fields: string[];
  before: Row;
  after: Row;
  current: Row;
}

/** One comparison, tied to the exact head used to read its current values. */
interface Review {
  changes: Difference[];
  reviewedAt: number;
  canUndo: boolean;
  canRestore: boolean;
}

/**
 * Use text nodes for every value, including row labels and untrusted copied content.
 * @param parent - Destination element.
 * @param tag - Fixed presentation tag.
 * @param value - Plain text or multiline note.
 * @returns Appended control.
 */
function add(parent: HTMLElement, tag: string, value = ""): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = value;
  parent.append(node);
  return node;
}

/**
 * Make stored technical names readable without using them as HTML or selectors.
 * @param key - Action or field.
 * @returns Plain words.
 */
function words(key: string): string {
  return key
    .replaceAll(".", " · ")
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

/**
 * Explain empty wording separately from a missing row.
 * @param row - Version in the comparison.
 * @param field - Selected column.
 * @returns Readable value or placeholder.
 */
function value(row: Row, field: string): string {
  if (!row) return text("timelineAbsent");
  if (row[field] === null || row[field] === "") return text("timelineBlank");
  return String(row[field]);
}

/**
 * Preserve line breaks and separate changed fields, including attachments identified by hash.
 * @param host - Comparison region.
 * @param difference - Stable version of one touched row.
 */
function details(host: HTMLElement, difference: Difference): void {
  const section = add(host, "section");
  for (const field of difference.fields) {
    add(section, "h4", words(difference.entity + "." + field));
    const list = add(section, "dl");
    for (const [label, row] of [
      ["timelineBefore", difference.before],
      ["timelineAfter", difference.after],
      ["timelineCurrent", difference.current],
    ] as const) {
      add(list, "dt", text(label));
      add(list, "dd", value(row, field));
    }
  }
}

/**
 * Present a fresh comparison after a concurrent edit. The original intent is never retried automatically.
 * @param editor - Current file binding.
 * @param panel - Existing dialog.
 * @param reason - Host rejection.
 */
function problem(editor: Editor, panel: HTMLElement, reason: unknown): void {
  const alert = panel.querySelector<HTMLElement>(".dialog-error")!;
  alert.textContent = errorMessage(reason);
  if (reason instanceof Error && ["stale_revision", "timeline_conflict"].includes(reason.message)) {
    if (reason.message === "stale_revision") alert.textContent = text("timelineReviewOutdated");
    alert.append(
      command(
        text("timelineReviewAgain"),
        () =>
          void run(async () => {
            await editor.drafts.refresh();
            editor.paint();
            history(editor, editor.drafts.data.workflows!.timeline!);
          }),
      ),
    );
  }
}

/**
 * Commit reviewed wording without overwriting a later edit or losing a local draft.
 * @param editor - Current meeting window.
 * @param panel - Owning dialog.
 * @param edit - Identifiers and choice of saved side.
 */
function correct(editor: Editor, panel: HTMLElement | undefined, edit: object): void {
  if (!ready(editor)) return;
  void run(async () => {
    try {
      await editor.drafts.commit({ kind: "workflow", feature: "timeline", edit });
      editor.paint();
    } catch (error) {
      const target = panel ?? dialog(text("timelineOpen"));
      target.classList.add("timeline");
      problem(editor, target, error);
    }
  });
}

/**
 * Fetch no row data until the user selects its revision.
 * @param editor - Current document.
 * @param revision - Action to inspect.
 * @param recycle - Label the command as restoring a deletion.
 */
export function compare(editor: Editor, revision: number, recycle = false): void {
  const panel = dialog(text("timelineReview", { revision }));
  panel.classList.add("timeline");
  void run(async () => {
    try {
      const review = (await inspectTimeline(editor, { kind: "compare", revision })) as Review;
      for (const row of review.changes) details(panel, row);
      if (review.canRestore) {
        if (!review.canUndo) add(panel, "p", text("timelineLaterEdits"));
        add(panel, "p", text("timelineRestoreHint"));
        for (const after of [false, true]) {
          panel.append(
            command(text(after ? "timelineRestoreAfter" : "timelineRestoreBefore"), () =>
              correct(editor, panel, {
                kind: "restore",
                revision,
                after,
                reviewedAt: review.reviewedAt,
              }),
            ),
          );
        }
      } else if (review.canUndo) {
        const title = recycle ? text("timelineGroup", { revision }) : text("timelineUndo");
        panel.append(command(title, () => undo(editor, revision)));
      } else add(panel, "p", text("timelineLaterEdits"));
    } catch (error) {
      problem(editor, panel, error);
    }
  });
}

/**
 * Choose the duration for future deletions while leaving scheduled copies alone.
 * @param editor - Active host-bound repository.
 * @param host - Recycle panel.
 * @param days - Current setting.
 */
function policy(editor: Editor, host: HTMLElement, days: number): void {
  const form = document.createElement("form");
  const input = document.createElement("input");
  input.type = "number";
  input.min = "1";
  input.max = "3650";
  input.required = true;
  input.value = String(days);
  add(form, "label", text("timelinePolicy")).append(input);
  add(form, "button", text("timelinePolicySave"));
  form.onsubmit = (event) => {
    event.preventDefault();
    save(editor, "timeline", { kind: "retention", days: input.valueAsNumber });
  };
  host.append(form);
  add(host, "p", text("timelinePolicyHelp"));
}

/**
 * List current expiry dates and restore by original group, never by display name.
 * @param editor - Current document.
 * @param state - Snapshot of recoverable items.
 */
function bin(editor: Editor, state: Timeline): void {
  const panel = dialog(text("timelineBin"));
  panel.classList.add("timeline");
  if (!state.bin.length) add(panel, "p", text("timelineNoDeleted"));
  for (const item of state.bin) {
    const row = add(panel, "section");
    const link = command(item.name, () => compare(editor, item.revision, true));
    row.append(link);
    add(row, "small", words(item.kind) + " · " + item.id + " · " + dateTime(item.deleted));
    add(row, "p", text("timelineExpiry", { time: dateTime(item.expires) }));
  }
  policy(editor, panel, state.days);
}

/**
 * Show a compact list of activity. Additional pages use a stable exclusive cursor.
 * @param editor - Current document.
 * @param panel - History dialog.
 * @param entries - Newest event first.
 * @param meetingId - Optional meeting filter.
 */
function list(editor: Editor, panel: HTMLElement, entries: HistoryEvent[], meetingId?: string): void {
  if (!entries.length) add(panel, "p", text("timelineEmpty"));
  for (const event of entries) {
    const row = add(panel, "section");
    const label = text("timelineAction", { revision: event.revision, action: words(event.action) });
    const link = command(label, () => compare(editor, event.revision));
    link.dataset.revision = String(event.revision);
    row.append(link);
    add(row, "time", dateTime(event.time));
    if (event.undone) add(row, "em", text("timelineUndone"));
    add(
      row,
      "small",
      text("timelineOrigin", { target: event.target, change: event.change, device: event.device }),
    );
  }
  if (entries.length === 20) {
    const next = command(text("timelineOlder"), () => {
      next.remove();
      load(editor, panel, meetingId, entries.at(-1)!.revision);
    });
    panel.append(next);
  }
}

/**
 * Request one additional page at the current revision.
 * @param editor - Active workspace.
 * @param panel - History dialog.
 * @param meetingId - Optional meeting scope.
 * @param before - Exclusive cursor.
 */
function load(editor: Editor, panel: HTMLElement, meetingId?: string, before?: number): void {
  void run(async () => {
    try {
      const page = (await inspectTimeline(editor, { kind: "events", meetingId, before })) as {
        events: HistoryEvent[];
      };
      list(editor, panel, page.events, meetingId);
    } catch (error) {
      problem(editor, panel, error);
    }
  });
}

/**
 * Show all actions or only those associated with one meeting.
 * @param editor - Active binding.
 * @param state - Lightweight history headers.
 * @param meetingId - Selected meeting if opened from its content.
 */
export function history(editor: Editor, state: Timeline, meetingId?: string): void {
  const panel = dialog(text(meetingId ? "timelineMeeting" : "timelineOpen"));
  panel.classList.add("timeline");
  if (meetingId) return load(editor, panel, meetingId);
  panel.append(command(text("timelineBin"), () => bin(editor, state)));
  add(panel, "h3", text("timelineRecent"));
  list(editor, panel, state.events);
}
