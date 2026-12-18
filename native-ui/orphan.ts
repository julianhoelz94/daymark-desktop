/** @file Keep drafts accessible when a different window removes the original meeting, question or reply. */
import type { Editor } from "./editor";
import { element, status } from "./elements";
import { text, type Label } from "./labels";
import { suspended } from "./tabs";

/**
 * Stop local removal if a different tab still needs this reply.
 * @param editor - Current file binding.
 * @param id - Exact reply to remove.
 * @returns Whether removal must stop.
 */
export function protectReply(editor: Editor, id: string): boolean {
  const blocked = suspended(
    editor,
    ({ forms, images }) =>
      !!(forms["agenda-reply-text-" + id + ":" + id] || forms["action-form:" + id] || images[id]),
  );
  if (blocked) status(text("tabReplyBusy"), true);
  return blocked;
}

/**
 * Offer literal input for manual recovery even in a WebView without clipboard access.
 * @param area - Recovery notice for one draft.
 * @param name - Field label.
 * @param value - Unmodified local draft, including any line breaks.
 * @param multiline - Keep paragraphs intact even when the clipboard is unavailable.
 */
function offer(area: HTMLElement, name: Label, value: string, multiline = false): void {
  const field = document.createElement(multiline ? "textarea" : "input");
  field.readOnly = true;
  field.value = value;
  const label = document.createElement("label");
  label.append(text(name), field);
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = text("tabCopy", { field: text(name) });
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      if (field.isConnected) status(text("tabCopied"));
    } catch {
      if (!field.isConnected) return;
      field.focus();
      field.select();
      status(text("tabSelect"));
    }
  };
  area.append(label, copy);
}

/** Fields whose owners may disappear independently in another window. */
type Line = { label: Label; field: string; message: Label };

/**
 * Resolve ownership by form and ID. Never move a draft to another meeting with a similar title.
 * @param form - Bound form name.
 * @param id - Stable owner in the draft checkpoint.
 * @param meetings - Still available meeting IDs.
 * @param points - Still available agenda point IDs.
 * @param replies - Still available answer IDs.
 * @returns Recovery controls only when the parent no longer exists.
 */
function missing(
  form: string,
  id: string,
  meetings: Set<string>,
  points: Set<string>,
  replies: Set<string>,
): Line | undefined {
  if (!replies.has(id) && form === "agenda-reply-text-" + id)
    return { field: "reply-text-" + id, label: "reply", message: "tabReplyGone" };
  if (!points.has(id)) {
    if (form === "agenda-point-text-" + id)
      return { field: "point-text-" + id, label: "point", message: "tabPointGone" };
    if (form === "agenda-add-reply-" + id)
      return { field: "add-reply-" + id, label: "reply", message: "tabPointGone" };
  }
  if (meetings.has(id)) return;
  switch (form) {
    case "rename-form":
      return { field: "rename", label: "meetingTitle", message: "tabMeetingGone" };
    case "agenda-meeting-note":
      return { field: "meeting-note", label: "meetingNotes", message: "tabMeetingGone" };
    case "agenda-meeting-decision":
      return { field: "meeting-decision", label: "meetingDecision", message: "tabMeetingGone" };
    case "agenda-add-point":
      return { field: "add-point", label: "point", message: "tabMeetingGone" };
  }
}

/**
 * Keep each paragraph separate from a linked task and its attachment.
 * @param editor - Current tab.
 * @param id - Removed record.
 * @param form - One affected draft.
 * @param line - Editable paragraph, omitted for a linked task.
 */
function banner(editor: Editor, id: string, form: string, line?: Line): void {
  const area = document.createElement("section");
  area.className = "draft-conflict";
  area.textContent = text(line?.message ?? "tabTaskGone");
  const drafts = editor.drafts;
  if (line) {
    offer(area, line.label, drafts.pending(form, id, line.field)!, true);
    const linked = drafts.pending(form, id, "agenda-task");
    if (linked) offer(area, "tabTaskId", linked);
  } else {
    for (const key of ["task", "plan", "deadline"] as const) {
      const value = drafts.pending(form, id, key);
      if (value !== undefined) offer(area, key, value);
    }
    const png = drafts.image(id);
    if (png) offer(area, "tabPng", png);
  }
  const discard = document.createElement("button");
  discard.type = "button";
  discard.className = "danger";
  discard.textContent = text("tabDiscard");
  discard.onclick = () => {
    drafts.discard(form, id);
    if (!line) drafts.stage(id);
    area.remove();
  };
  area.append(discard);
  element("draft-recovery").append(area);
}

/**
 * Inspect the whole tab across all meetings. Standalone tasks belong to a topic or the combined view.
 * @param editor - Active workspace after reconciliation.
 */
export function orphan(editor: Editor): void {
  const { drafts } = editor;
  if (!drafts.dirty) return;
  const { forms, images } = drafts.snapshot();
  const meetings = new Set(drafts.data.meetings.map((item) => item.id));
  const points = new Set(drafts.data.points.map((item) => item.id));
  const live = new Set(drafts.data.replies.map((reply) => reply.id));
  const topics = new Set(["*", ...drafts.data.topicIds]);
  const actions = new Set(Object.keys(images));
  for (const key of Object.keys(forms)) {
    const [form, owner] = key.split(":");
    const line = missing(form, owner, meetings, points, live);
    if (line) banner(editor, owner, form, line);
    if (form === "action-form" && !topics.has(owner)) actions.add(owner);
  }
  for (const id of actions) {
    if (!live.has(id)) banner(editor, id, "action-form");
  }
}
