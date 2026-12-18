/** @file Activate only local record identities. A saved link can never launch a URL or another file. */
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { element, status } from "./elements";
import { command } from "./features";
import { openInbox } from "./inbox";
import { text } from "./labels";
import { openResource } from "./resources";
import { compare, ready } from "./timeline-view";
import { catalog, context, lookup, parts, type Place, type Reference } from "./mention-data";
import { bindMentions } from "./mention-picker";

export { bindMentions };
export { mentionText } from "./mention-data";

/**
 * Resolve the precise field again immediately before opening it.
 * @param editor - Original local window.
 * @param item - Source field or target.
 */
function jump(editor: Editor, item: Place): void {
  switch (item.kind) {
    case "inbox":
      openInbox(editor, item.id);
      break;
    case "resource":
      openResource(editor, item.id);
      break;
    case "task":
      editor.openRecord("action", item.id, "action-name");
      break;
    case "point":
    case "reply":
      editor.openRecord("meeting", item.meeting!, item.kind + "-" + item.id);
      break;
    case "meeting":
      editor.openRecord("meeting", item.id, "meeting-name");
      break;
    default:
      editor.openRecord("meeting", item.id, item.kind + "-body");
  }
}

/**
 * A missing answer or point can also belong to a deleted meeting.
 * @param data - Live owner of the saved text.
 * @param ref - Previously recorded target and optional meeting.
 * @returns A reviewable deletion group when still retained.
 */
function deleted(data: Workspace, ref: Reference): number | undefined {
  if (!data.writable || ref.repository !== data.repositoryId) return;
  const bin = data.workflows?.timeline?.bin ?? [];
  const kind = ref.kind === "note" ? "meeting" : ref.kind;
  const exact = bin.find((item) => item.kind === kind && item.id === ref.id);
  if (exact) return exact.revision;
  if (ref.kind === "reply" || ref.kind === "point")
    return bin.find((item) => item.kind === "meeting" && item.id === ref.meeting)?.revision;
}

/**
 * Recheck the originating repository and destination after a tab refresh.
 * @param editor - Window which displayed the label.
 * @param ref - Untrusted address.
 * @param recovery - Reviewed group, absent for ordinary navigation.
 */
function activate(editor: Editor, ref: Reference, recovery?: number): void {
  const data = editor.drafts.data;
  const current = lookup(data, ref);
  if (current && !recovery) jump(editor, current);
  else if (recovery && deleted(data, ref) === recovery) {
    if (ready(editor)) compare(editor, recovery, true);
  } else status(text("mentionChanged"), true);
}

/**
 * Use a button for a live destination and plain text for foreign or stale labels.
 * @param editor - Workspace that owns the parent text.
 * @param ref - Saved reference.
 * @returns Keyboard target or inert text.
 */
function chip(editor: Editor, ref: Reference): HTMLElement {
  const data = editor.drafts.data;
  const current = lookup(data, ref);
  const title = "@" + (current?.title ?? ref.label);
  const recovery = current ? undefined : deleted(data, ref);
  if (!current && !recovery) {
    const missing = document.createElement("span");
    missing.className = "mention-missing";
    missing.textContent =
      title + " · " + text(ref.repository === data.repositoryId ? "mentionMissing" : "mentionForeign");
    return missing;
  }
  const link = command(recovery ? title + " · " + text("mentionRecover") : title, () => {
    link.closest("dialog")?.close();
    activate(editor, ref, recovery);
  });
  link.className = recovery ? "mention-link mention-restore" : "mention-link";
  link.dataset.mention = ref.id;
  if (current) {
    link.title = context(current);
    link.setAttribute("aria-label", title + " · " + link.title);
  }
  link.addEventListener("click", (event) => event.stopPropagation());
  link.addEventListener("keydown", (event) => event.stopPropagation());
  return link;
}

/**
 * Present original whitespace and inline links with no HTML interpretation.
 * @param editor - Owning file.
 * @param host - Plain text area outside any button.
 * @param value - Text exactly as stored, never used as markup or a path.
 */
export function renderMentions(editor: Editor, host: HTMLElement, value: string): void {
  host.replaceChildren();
  for (const item of parts(value)) host.append(typeof item === "string" ? item : chip(editor, item));
}

/**
 * Backlinks are derived from committed fields and travel with neither local UI state nor drafts.
 * @param editor - Active workspace.
 * @param host - Container for this specific item.
 * @param kind - Target type.
 * @param id - Stable target ID.
 */
export function backlinks(editor: Editor, host: HTMLElement, kind: Place["kind"], id: string): void {
  const data = editor.drafts.data;
  const sources = catalog(data).sources.get(kind + "/" + id);
  if (!sources?.length) return;
  const section = document.createElement("details");
  section.className = "mention-backlinks";
  section.dataset.mention = id;
  const summary = document.createElement("summary");
  summary.textContent = text("mentionOthers", { count: sources.length });
  section.append(summary);
  for (const source of sources) {
    const location = { ...source, repository: data.repositoryId, label: source.title };
    const back = command(source.title + " · " + context(source), () => {
      back.closest("dialog")?.close();
      activate(editor, location);
    });
    back.dataset.source = source.id;
    section.append(back);
  }
  host.append(section);
}

/**
 * Decorate saved text only. Pending text in the editor remains the source of truth.
 * @param editor - Current file.
 * @param host - Reading paragraph or document heading.
 */
function decorate(editor: Editor, host: HTMLElement): void {
  const value = host.textContent ?? "";
  if (value.includes("](daymark://")) renderMentions(editor, host, value);
}

/**
 * Give each answer, question and note its own jump-back list.
 * @param editor - Active meeting editor.
 */
function meeting(editor: Editor): void {
  const view = element("meeting-view");
  for (const host of view.querySelectorAll<HTMLElement>(
    "#meeting-name,#note-body,#decision-body,.agenda-row p[data-id]",
  )) {
    decorate(editor, host);
    if (host.dataset.id && host.id !== "meeting-name")
      backlinks(
        editor,
        host.parentElement!,
        host.closest(".agenda-answer") ? "reply" : "point",
        host.dataset.id,
      );
  }
  backlinks(editor, element("note"), "note", editor.selected);
  backlinks(editor, view, "meeting", editor.selected);
}

/**
 * Wire only the currently visible editor after the document is rebuilt.
 * @param editor - Window with a current repository binding.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (!(data.schemaVersion >= 5)) return;
  if (editor.view === "meeting") meeting(editor);
  if (editor.view === "action") {
    decorate(editor, element("action-name"));
    backlinks(editor, element("action-view"), "task", editor.selected);
  }
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "#meeting-form:not([hidden]) #meeting,#action-form:not([hidden]) #task,#meeting-view:not([hidden]) .composer textarea",
  ))
    bindMentions(editor, field);
}
