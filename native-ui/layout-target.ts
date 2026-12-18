/** @file Resolve secondary views strictly against the current repository by stable identity. */
import type { Editor } from "./editor";
import { snapshot, type TabView } from "./tab-view";

/**
 * Resolve a paragraph to the meeting containing it without altering the live editor.
 * @param editor - Current file.
 * @param kind - Paragraph kind or ordinary meeting.
 * @param id - Stable paragraph or meeting key.
 * @returns A tab for a saved meeting or nothing if the paragraph is unavailable.
 */
function meeting(editor: Editor, kind: string, id: string): TabView | undefined {
  const data = editor.drafts.data;
  const point = kind === "reply" ? data.replies.find((row) => row.id === id)?.pointId : id;
  const owner = kind === "meeting" ? id : data.points.find((row) => row.id === point)?.meetingId;
  const row = data.meetings.find((item) => item.id === owner);
  if (!row) return;
  const tab = snapshot(editor);
  tab.view = "meeting";
  tab.selected = row.id;
  tab.reply = kind === "reply" ? id : "";
  tab.topic = row.topicId;
  if (kind === "point" || kind === "reply") {
    tab.companion = { kind, id };
    tab.cursor.field = kind + "-" + id;
  }
  return tab;
}

/**
 * Create a clean reference tab. Never duplicate another tab's drafts or selected reply.
 * @param editor - Active host-bound repository.
 * @param kind - Kind chosen by the local search or filing UI.
 * @param id - Exact record key.
 * @returns A view if the owner exists in this revision.
 */
export function resolveTab(editor: Editor, kind: string, id: string): TabView | undefined {
  if (["meeting", "point", "reply"].includes(kind)) return meeting(editor, kind, id);
  const data = editor.drafts.data;
  const tab = snapshot(editor);
  tab.reply = "";
  if (kind === "topic" || kind === "resource") {
    const topic =
      kind === "topic" ? id : data.workflows?.resources?.items.find((row) => row.id === id)?.topicId;
    if (!topic || !data.topics.some((row) => row.id === topic)) return;
    tab.view = "board";
    tab.selected = "";
    tab.topic = topic;
    tab.companion = { kind, id };
    return tab;
  }
  if (!["action", "task", "occurrence"].includes(kind)) return;
  const owner = kind === "occurrence" ? data.occurrences.find((row) => row.id === id)?.taskId : id;
  const task = data.tasks.find((row) => row.id === owner);
  if (!task) return;
  tab.view = "action";
  tab.selected = task.id;
  tab.topic = task.topicId;
  tab.calendar.occurrence = kind === "occurrence" ? id : undefined;
  tab.calendar.card = undefined;
  if (kind === "occurrence") tab.companion = { kind, id };
  return tab;
}

/**
 * Prefer a directly related record. A clean Week is useful even before any meetings exist.
 * @param editor - Current primary view.
 * @returns A new reference tab.
 */
export function relatedTab(editor: Editor): TabView {
  const { links } = editor.drafts.data;
  const fromMeeting = editor.view === "meeting";
  const link = links.find((item) => (fromMeeting ? item.meetingId : item.taskId) === editor.selected);
  if (link) {
    const linked = fromMeeting
      ? resolveTab(editor, "task", link.taskId)
      : resolveTab(editor, "meeting", link.meetingId);
    if (linked) return linked;
  }
  return { ...snapshot(editor), view: "week", selected: "", reply: "" };
}

/**
 * Reuse existing tabs only for the same exact subrecord or occurrence.
 * @param tab - Suspended tab.
 * @param target - Requested destination.
 * @returns Whether this is the same destination.
 */
export function sameTab(tab: TabView, target: TabView): boolean {
  return (
    tab.view === target.view &&
    tab.selected === target.selected &&
    tab.companion?.kind === target.companion?.kind &&
    tab.companion?.id === target.companion?.id
  );
}
