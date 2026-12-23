/** @file A single inline editor moves through the meeting's title, points, replies and notes. */
import { mentionText } from "./mention-data";
import type { Editor } from "./editor";
import type { Workspace } from "./bridge";
import { element } from "./elements";
import { icon } from "./symbol";
import { openTasks } from "./sessionbook-templates";
import { autosave } from "./agenda-input";
import { label, text, type Label } from "./labels";

/**
 * Add a localized command, pairing familiar symbols with tooltips and accessible names.
 * @param parent - Containing paragraph or section.
 * @param id - Stable control identifier.
 * @param key - Action name.
 * @param action - Keyboard or pointer activation.
 * @returns A command button.
 */
export function control(
  parent: HTMLElement,
  id: string,
  key: Label,
  action: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.id = id;
  button.type = "button";
  label(button, key);
  button.onclick = action;
  parent.append(button);
  return button;
}

/** Identify the one editable block and its command. */
interface Block {
  id: string;
  owner: string;
  value: string;
  title: string;
  back: string;
  advance: string;
  edit: Record<string, string>;
  trigger?: string;
}

/**
 * Reference another topic's task only when composing a new question.
 * @param field - Active point composer.
 * @param data - Current repository snapshot.
 * @param pending - A restored draft may already contain an explicit selection.
 */
function reference(field: HTMLTextAreaElement, data: Workspace, pending: boolean): void {
  if (!data.tasks.length) return;
  const select = document.createElement("select");
  select.id = "agenda-task";
  select.setAttribute("aria-label", text("agendaTask"));
  select.add(new Option(text("agendaTask"), ""));
  /** Defer the existing cross-topic control until a user writes or opens it. */
  const populate = () => {
    field.removeEventListener("input", populate);
    select.removeEventListener("focus", populate);
    const topics = new Map(data.topics.map((row) => [row.id, row.title]));
    const open = data.workflows?.sessionbook ? openTasks(data) : undefined;
    for (const task of data.tasks) {
      if (open && !open.has(task.id)) continue;
      const suffix = open ? " · " + task.id.slice(0, 8) : "";
      select.add(
        new Option(topics.get(task.topicId) + " · " + mentionText(data, task.title) + suffix, task.id),
      );
    }
  };
  field.form!.append(select);
  if (pending || !data.workflows?.sessionbook) populate();
  else {
    field.addEventListener("input", populate);
    select.addEventListener("focus", populate);
  }
}

/**
 * Save one block without replacing the identities of adjacent paragraphs.
 * @param editor - Current workspace.
 * @param line - Single active composer.
 * @param block - Identity and operation.
 */
function bind(editor: Editor, line: HTMLTextAreaElement, block: Block): void {
  const { edit, id, owner, back } = block;
  let advance = block.advance;
  let inline = id;
  let committed = false;
  const redraw = autosave(editor, line, owner, back);
  editor.drafts.bind(
    line.form!.id,
    owner,
    (values) => {
      if (id === "rename") return { kind: "rename", title: values[id], meetingId: owner };
      const agendaTaskId = values["agenda-task"] || undefined;
      return {
        kind: "agenda",
        edit: { ...edit, text: values[id], ...(agendaTaskId ? { agendaTaskId } : {}) },
      };
    },
    (result) => {
      committed = true;
      if (id === "add-point") {
        const point = result.points.filter((item) => item.meetingId === owner).at(-1)!;
        advance = "add-reply-" + point.id;
        inline = "point-text-" + point.id;
      } else if (edit.kind === "reply") {
        editor.reply = edit.replyId || result.replies.at(-1)!.id;
        inline = "reply-text-" + editor.reply;
      }
    },
    () => redraw(advance, inline, committed),
  );
}

/**
 * Give static text a direct edit action and support keyboard activation.
 * @param trigger - Document text or toolbar command.
 * @param edit - Open this block in the composer.
 */
function activate(trigger: HTMLElement, edit: () => void): void {
  trigger.onclick = edit;
  if (trigger instanceof HTMLButtonElement) return;
  trigger.dataset.write = "true";
  trigger.tabIndex = 0;
  trigger.onkeydown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      edit();
    }
  };
}

/**
 * Show text in reading order. Mount the editor only at the current insertion point.
 * @param editor - Owner of the active view and pending changes.
 * @param anchor - Static text, or the insertion point for a new paragraph.
 * @param block - Persistence and focus information for this paragraph.
 */
export function writer(editor: Editor, anchor: HTMLElement, block: Block): void {
  const { id, owner, value, title } = block;
  const formId = id === "rename" ? "rename-form" : "agenda-" + id;
  const pending = editor.drafts.pending(formId, owner, id);
  /** Move the one document editor to this block. */
  const start = () => {
    editor.continuing = "";
    editor.writing = id;
    editor.actionReply = "";
    editor.paint(id);
  };
  if (block.trigger) activate(element(block.trigger), start);
  if (pending !== undefined) {
    anchor.hidden = false;
    anchor.classList.add("pending-line");
    anchor.dataset.pending = text("noteDraft");
    anchor.textContent = pending;
  }
  if (!anchor.hidden) activate(anchor, start);
  if (editor.writing !== id) return;
  anchor.hidden = true;
  const form = document.createElement("form");
  form.id = formId;
  form.className = "composer";
  anchor.after(form);
  const field = document.createElement("textarea");
  field.id = id;
  field.setAttribute("aria-label", title);
  field.placeholder = title;
  field.rows = 1;
  field.value = value;
  if (id.startsWith("add-reply-")) field.className = "agenda-response";
  if (id === "rename") field.className = "document-title";
  form.append(field);
  if (id === "add-point") reference(field, editor.drafts.data, pending !== undefined);
  const hint = document.createElement("small");
  hint.textContent = text("enterHint");
  form.append(hint);
  const undo = control(form, "discard-" + id, "discardAgenda", () => {
    editor.drafts.discard(formId, owner);
    editor.writing = "";
    editor.paint(block.back);
  });
  icon(undo, "M6 6l12 12M6 18 18 6");
  bind(editor, field, block);
  /** Grow with the line until the window-height cap. */
  const resize = () => {
    field.style.height = "auto";
    field.style.height = field.scrollHeight + 2 + "px";
  };
  field.addEventListener("input", resize);
  resize();
}
