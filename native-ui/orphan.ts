/** @file Keep drafts accessible when a different window removes their original reply. */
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
 */
function offer(area: HTMLElement, name: Label, value: string): void {
  const field = document.createElement(name === "reply" ? "textarea" : "input");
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

/**
 * Keep each reply edit separate from a linked task and its attachment.
 * @param editor - Current tab.
 * @param id - Removed reply.
 * @param form - One affected draft.
 */
function banner(editor: Editor, id: string, form: string): void {
  const area = document.createElement("section");
  area.className = "draft-conflict";
  const task = form === "action-form";
  area.textContent = text(task ? "tabTaskGone" : "tabReplyGone");
  const drafts = editor.drafts;
  if (task) {
    for (const key of ["task", "plan", "deadline"] as const) {
      const value = drafts.pending(form, id, key);
      if (value !== undefined) offer(area, key, value);
    }
    const png = drafts.image(id);
    if (png) offer(area, "tabPng", png);
  } else offer(area, "reply", drafts.pending(form, id, "reply-text-" + id)!);
  const discard = document.createElement("button");
  discard.type = "button";
  discard.className = "danger";
  discard.textContent = text("tabDiscard");
  discard.onclick = () => {
    drafts.discard(form, id);
    if (task) drafts.stage(id);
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
  const live = new Set(drafts.data.replies.map((reply) => reply.id));
  const topics = new Set(["*", ...drafts.data.topicIds]);
  const actions = new Set(Object.keys(images));
  for (const key of Object.keys(forms)) {
    const [form, owner] = key.split(":");
    if (live.has(owner)) continue;
    if (form === "agenda-reply-text-" + owner) banner(editor, owner, form);
    if (form === "action-form" && !topics.has(owner)) actions.add(owner);
  }
  for (const id of actions) {
    if (!live.has(id)) banner(editor, id, "action-form");
  }
}
