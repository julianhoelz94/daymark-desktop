/** @file Resolve typed meeting links by identity and keep their dates current. */
import type { MeetingLink } from "../src/entities/commands";
import { focusReply } from "./agenda-rows";
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { status } from "./elements";
import { command, dialog, save } from "./features";
import { calendarDay, text } from "./labels";
import { icon } from "./symbol";
import { button, node, shortDate } from "./week-controls";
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
 * @param day - Optional anchor for compact Week links.
 * @returns Visible link with an independent remove command for writers.
 */
function reference(editor: Editor, item: WeekItem, ref: Reference, day?: string): HTMLElement {
  const { link, meeting } = ref;
  const row = node("div", "", "planner-reference");
  const kind = text(link.kind === "action" ? "weekAction" : "weekAgenda");
  const when = meeting?.day ? calendarDay(meeting.day) : text("plannerUndated");
  const caption = [kind, when, meeting?.title ?? text("plannerMissing")].join(" · ");
  const role = day && link.kind === "action" ? text("weekActionShort") : kind;
  const date = day && meeting?.day ? shortDate(meeting.day, day) : when;
  const jump = button(role + " · " + date, () => {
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
  if (editor.drafts.data.writable && meeting) {
    const remove = button(text("plannerRemove"), () => review(editor, link, caption, item.task.title));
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
  const anchor = host.classList.contains("week-card") ? day : undefined;
  refs.forEach((ref, i) => (i < 2 ? group : list).append(reference(editor, item, ref, anchor)));
  if (refs.length > 2) group.append(list);
  host.append(group);
}
