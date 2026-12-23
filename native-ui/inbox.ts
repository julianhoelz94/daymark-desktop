/** @file Capture a thought without submitting, discarding or navigating away from a meeting draft. */
import type { Editor } from "./editor";
import { busy, status } from "./elements";
import { text } from "./labels";
import { glyph, icon } from "./symbol";
import { button, node } from "./week-controls";
import { bindMentions, mentionText } from "./mention";
import { InboxSession, type Target } from "./inbox-write";
import { browse } from "./inbox-list";
import { refreshShortcut } from "./inbox-shortcut";

/** Validate the foreground document before opening either dialog.
 * @param editor - Invoking window.
 * @param write - Require a writable destination.
 * @returns Whether this window can service the request.
 */
function ready(editor: Editor, write: boolean): boolean {
  if (busy() || document.querySelector("dialog[open]")) return false;
  const data = editor.drafts.data;
  if (!data.repositoryId || !data.workflows?.inbox || (write && !data.writable)) {
    status(text("inboxClosed"), true);
    return false;
  }
  return true;
}

/** Reference only a saved, stable record, never the active editor's uncommitted words.
 * @param editor - Initiating document.
 * @returns Selected record for the capture, when available.
 */
function origin(editor: Editor): { originKind: Target; originId: string; title: string } | undefined {
  const {
    view,
    selected,
    drafts: { data },
  } = editor;
  const record =
    view === "meeting"
      ? data.meetings.find((m) => m.id === selected)
      : view === "action"
        ? data.tasks.find((t) => t.id === selected)
        : undefined;
  if (record && data.topics.some((topic) => topic.id === record.topicId && !topic.archived))
    return {
      originKind: view === "meeting" ? "meeting" : "task",
      originId: record.id,
      title: record.title,
    };
}

/** Open the keyboard composer with the current repository and original record visible.
 * @param editor - Visible workspace.
 */
export function capture(editor: Editor): void {
  if (!ready(editor, true)) return;
  const session = new InboxSession(editor, true);
  const { host } = session;
  const original = origin(editor);
  const from = node("p", "", "inbox-origin");
  host.append(from);
  /** Recheck the same source after a stale read. Never switch to a different source.
   * @returns Confirmable origin, or an explicitly unlinked idea.
   */
  const review = () => {
    const source = origin(editor);
    if (!source || source.originId !== original?.originId || source.originKind !== original.originKind) {
      from.textContent = text("inboxUnlinked");
      return {};
    }
    from.textContent = text("inboxOrigin", { source: mentionText(editor.drafts.data, source.title) });
    return { originKind: source.originKind, originId: source.originId };
  };
  let context = review();
  const field = node("textarea");
  field.id = "capture-idea";
  field.placeholder = text("inboxPrompt");
  field.setAttribute("aria-label", text("inboxBody"));
  field.setAttribute("aria-describedby", "inbox-target capture-keys");
  field.rows = 4;
  const hint = node("small", text("inboxKeys"));
  hint.id = "capture-keys";
  /** Send a deliberate addition only. Keep the text in the field on every rejected write. */
  const submit = () => {
    const body = field.value;
    if (!body.trim() || body.includes("\0") || new TextEncoder().encode(body).length > 65536) {
      status(text("inboxInvalid"), true);
      field.focus();
      return;
    }
    void session.commit({ kind: "capture", body, ...context }, (revision) => {
      if (revision !== undefined) host.close();
      else {
        context = review();
        field.focus();
      }
    });
  };
  const footer = node("div", "", "inbox-row");
  footer.append(hint, button(text("inboxSave"), submit, "capture-submit"));
  host.append(field, footer);
  bindMentions(editor, field);
  field.addEventListener("keydown", (event) => {
    if (
      event.key !== "Enter" ||
      event.isComposing ||
      event.defaultPrevented ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (!event.repeat) submit();
  });
  field.focus();
}

/** Show pending ideas or the linked item targeted by a backlink.
 * @param editor - Bound document.
 * @param id - Optional entry in this repository.
 */
export function openInbox(editor: Editor, id?: string): void {
  if (ready(editor, false)) browse(new InboxSession(editor, false), id);
}

/** Attach the compact count and independent quick-capture action to the sidebar.
 * @param editor - Bound document.
 */
export function mountInbox(editor: Editor): void {
  const { writable, workflows } = editor.drafts.data;
  const slot = document.getElementById("inbox-slot");
  if (!slot) return;
  if (!workflows?.inbox) {
    slot.replaceChildren();
    return;
  }
  const count = workflows.inbox.items.filter((item) => item.filedId === null).length;
  const open = button(text("inboxTitle"), () => openInbox(editor), "inbox-open");
  open.onmousedown = (event) => event.preventDefault();
  open.setAttribute("aria-label", text("inboxCount", { count }));
  open.prepend(glyph("M3 13l3-9h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 13h5l2 3h4l2-3h5"));
  const badge = node("span", String(count));
  badge.id = "inbox-count";
  open.append(badge);
  slot.replaceChildren(open);
  if (writable) {
    const add = button(text("inboxCapture"), () => capture(editor), "capture-open");
    add.onmousedown = (event) => event.preventDefault();
    icon(add, "M5 12h14M12 5v14");
    slot.append(add);
    refreshShortcut();
  }
}
