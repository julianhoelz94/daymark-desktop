/** @file Resolve typed meeting links by identity and keep their dates current. */
import type { MeetingLink } from "../src/entities/commands";
import { focusReply } from "./agenda-rows";
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { status } from "./elements";
import { command, dialog, save } from "./features";
import { calendarDay, text } from "./labels";
import { mentionText } from "./mention-data";
import { glyph, icon } from "./symbol";
import { button, node } from "./week-controls";
import type { WeekItem } from "./week-days";

/** One relation with a possibly unavailable target. */
type Reference = { link: MeetingLink; meeting?: Workspace["meetings"][number]; distance: number };

/**
 * Never fall back to another reply from the same point or an equal meeting title.
 * @param data - Snapshot used to construct the opened record.
 * @param link - Exact typed reference.
 * @returns Stable focus identifier, or an empty string on a broken reference.
 */
function destination(data: Workspace, link: MeetingLink): string {
  const { meetingId, pointId, replyId } = link;
  if (!data.meetings.some((row) => row.id === meetingId)) return "";
  if (pointId && !data.points.some((row) => row.id === pointId && row.meetingId === meetingId))
    return "";
  if (!replyId && link.kind === "action") return "agenda-action-" + link.taskId;
  if (!replyId) return pointId ? "point-" + pointId : "meeting-name";
  if (!data.replies.some((row) => row.id === replyId && row.pointId === pointId)) return "";
  return focusReply(data, replyId);
}

/**
 * Review the exact relation. No unlink can delete a meeting, reply or task.
 * @param editor - Active workspace.
 * @param link - Selected relation.
 * @param caption - Type, date and title of the chosen meeting.
 * @param title - Task as seen by this window.
 */
function review(editor: Editor, link: MeetingLink, caption: string, title: string): void {
  const panel = dialog(text("plannerRemove"));
  const cancel = command(text("cancel"), () => panel.close());
  const remove = command(text("plannerRemove"), () => {
    panel.close();
    const { kind, ...ids } = link;
    save(editor, "planner", { kind: "unlink", relation: kind, ...ids });
  });
  panel.append(
    node("strong", title),
    node("p", caption),
    node("p", text("plannerConfirm")),
    cancel,
    remove,
  );
  cancel.focus();
}

/**
 * Keep the role and date readable even if the full title is long.
 * @param editor - Current workspace.
 * @param item - The card's exact occurrence.
 * @param ref - Typed relationship and resolved meeting.
 * @param display - Week icons, contextual information or standard dated references.
 * @returns Named link with a separate remove command in the expanded views.
 */
function reference(
  editor: Editor,
  item: WeekItem,
  ref: Reference,
  display: "icon" | "full" | "date",
): HTMLElement {
  const { link, meeting } = ref;
  const row = node("div", "", "planner-reference");
  const kind = text(link.kind === "action" ? "weekAction" : "weekAgenda");
  const when = meeting?.day ? calendarDay(meeting.day) : text("plannerUndated");
  const name = meeting ? mentionText(editor.drafts.data, meeting.title) : text("plannerMissing");
  const caption = [kind, when, name].join(" · ");
  const jump = button(display === "full" ? caption : kind + " · " + when, () => {
    const focus = destination(editor.drafts.data, link);
    if (!focus) return status(text("plannerMissing"), true);
    editor.calendar.occurrence = item.occurrence.id;
    editor.reply = link.replyId ?? "";
    editor.openRecord("meeting", link.meetingId, focus);
  });
  jump.className = "planner-link";
  jump.title = caption;
  jump.setAttribute("aria-label", caption);
  row.append(jump);
  if (display === "icon") {
    const people =
      "M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M12 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4.5a3.5 3.5 0 0 1 0 6.5m1 3a5 5 0 0 1 5 5v1";
    const agenda =
      "M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 8h8m-8 4h8m-8 4h5";
    jump.replaceChildren(glyph(link.kind === "action" ? people : agenda));
    return row;
  }
  if (editor.drafts.data.writable && meeting) {
    const remove = button(text("plannerRemove"), () =>
      review(editor, link, caption, mentionText(editor.drafts.data, item.task.title)),
    );
    icon(remove, "M6 6l12 12M6 18 18 6");
    remove.setAttribute("aria-label", text("plannerRemove") + " · " + caption);
    row.append(remove);
  }
  return row;
}

/**
 * Present the nearest two meetings first. Undated or unavailable targets sort last.
 * @param editor - Current workspace.
 * @param item - Task occurrence displayed on the card.
 * @param host - Card or detail area.
 * @param day - Visible card date, defaulting to the current calendar anchor.
 */
export function meetingLinks(
  editor: Editor,
  item: WeekItem,
  host: HTMLElement,
  day = editor.calendar.anchor,
): void {
  const { links, meetings } = editor.drafts.data;
  const refs: Reference[] = [];
  for (const link of links) {
    if (link.taskId !== item.task.id) continue;
    const meeting = meetings.find((row) => row.id === link.meetingId);
    const distance = meeting?.day ? Math.abs(Date.parse(meeting.day) - Date.parse(day)) : Infinity;
    refs.push({ link, meeting, distance });
  }
  if (!refs.length) return;
  refs.sort((a, b) => a.distance - b.distance);
  const group = node("div", "", "planner-links");
  const list = node("details");
  list.append(node("summary", text("plannerMore", { count: refs.length - 2 })));
  const compact = host.classList.contains("week-meta");
  const full = host.classList.contains("week-info");
  refs.forEach((ref, i) => {
    const target = full || i < 2 ? group : list;
    target.append(reference(editor, item, ref, compact ? "icon" : full ? "full" : "date"));
  });
  if (!full && refs.length > 2) group.append(list);
  host.append(group);
}
