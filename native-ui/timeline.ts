/** @file Local action history, keyboard undo and independent meeting completion controls. */
import type { Editor } from "./editor";
import { status } from "./elements";
import { command, dialog, save, toolbar } from "./features";
import { glyph, icon } from "./symbol";
import { text, dateTime } from "./labels";
import { history, ready, undo } from "./timeline-view";
export { undo };

/** One durable group. Record IDs stay visible even when two user labels match. */
export interface HistoryEvent {
  revision: number;
  action: string;
  time: number;
  change: string;
  target: string;
  device: string;
  undone: boolean;
}

/** One recoverable item can belong to a larger reversible group. */
export interface Recycled {
  kind: string;
  id: string;
  revision: number;
  name: string;
  deleted: number;
  expires: number;
}

/** Lightweight metadata accompanying a committed snapshot. */
export interface Timeline {
  days: number;
  device?: string;
  bin: Recycled[];
  completed: Record<string, number>;
  events: HistoryEvent[];
}

declare module "./bridge" {
  /** Optional for preview files written by older versions. */
  interface Workflows {
    timeline?: Timeline;
  }
}

/**
 * Preserve editor-local undo and commands already handled by more specific views.
 * @param event - Keyboard event bubbling from this workspace.
 * @returns Whether to invoke application undo.
 */
function shortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey) return false;
  if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return false;
  return !(event.target as Element).closest("input,textarea,select,[contenteditable],dialog");
}

/**
 * Confirm the scope before moving any discussion to the recycle bin.
 * @param editor - Current meeting tab.
 * @param days - Current policy for newly deleted records.
 */
function remove(editor: Editor, days: number): void {
  if (!ready(editor)) return;
  const panel = dialog(text("timelineRemove"));
  const summary = document.createElement("p");
  summary.textContent = text("timelineDeleteWarning", { days });
  const apply = command(text("timelineConfirmDelete"), () =>
    save(editor, "timeline", { kind: "deleteMeeting", meetingId: editor.selected }),
  );
  panel.append(summary, apply);
}

/**
 * Keep the original completion timestamp visible while the user corrects wording.
 * @param editor - Active meeting.
 * @param state - Saved meeting metadata and history.
 */
function meeting(editor: Editor, state: Timeline): void {
  const area = document.getElementById("meeting-commands");
  if (editor.view !== "meeting" || !area) return;
  const id = editor.selected;
  if (state.completed[id]) {
    const stamp = document.createElement("span");
    stamp.id = "timeline-completed";
    stamp.textContent = text("timelineCompleted", { time: dateTime(state.completed[id]) });
    area.append(stamp);
  } else {
    const complete = command(text("timelineComplete"), () => {
      if (document.querySelector("#meeting-view .composer .draft-conflict"))
        return status(text("tabChoose"), true);
      save(editor, "timeline", { kind: "complete", meetingId: id });
    });
    // The composer flushes and replays identified commands only after the save succeeds.
    complete.id = "timeline-complete-" + id;
    complete.prepend(glyph("M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6"));
    area.append(complete);
  }
  const revisions = command(text("timelineMeeting"), () => history(editor, state, id));
  const trash = command(text("timelineRemove"), () => remove(editor, state.days));
  icon(revisions, "M3 11a9 9 0 1 1 3 8M3 5v6h6M12 7v5l4 2");
  icon(trash, "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7");
  area.append(revisions, trash);
}

/**
 * Attach only to this render's document. Keyboard undo ignores another device's most recent command.
 * @param editor - Active revision and view.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  const state = data.workflows?.timeline;
  if (!state || !data.writable) return;
  const control = toolbar(
    "timeline-open",
    text("timelineOpen"),
    "M3 11a9 9 0 1 1 3 8M3 5v6h6M12 7v5l4 2",
    () => history(editor, state),
  );
  meeting(editor, state);
  const recent = state.events.find(
    (e) =>
      !e.undone &&
      !["timeline.undo", "fixture.add", "fixture.remove"].includes(e.action) &&
      (!state.device || e.device === state.device),
  );
  if (!recent) return;
  control.closest("main")!.addEventListener("keydown", (event) => {
    if (!shortcut(event)) return;
    event.preventDefault();
    undo(editor, recent.revision);
  });
}
