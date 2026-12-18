/** @file Browse topic resources and link existing or new content to one exact owner. */
import type { Editor } from "./editor";
import { run, status } from "./elements";
import { command, dialog, toolbar } from "./features";
import { text, errorMessage } from "./labels";
import { icon } from "./symbol";
import { node } from "./week-controls";
import { pasteEvent, readClipboard, selectedFiles } from "./resources-clipboard";
import type { ResourceInput } from "./resources-format";
import { library } from "./resources-list";

/** A note and a meeting share a meeting ID but retain independent attachments. */
export interface ResourceTarget {
  kind: "task" | "note" | "meeting";
  id: string;
}
/** The snapshot only carries metadata. Read verified bytes for one item on demand. */
export interface ResourceItem extends Omit<ResourceInput, "payload" | "filename"> {
  id: string;
  topicId: string;
  hash: string;
  size: number;
  filename: string | null;
}
/** Logical entries and references, including legacy embedded attachments. */
interface Library {
  items: ResourceItem[];
  links: (ResourceTarget & { resourceId: string })[];
}
declare module "./bridge" {
  /** Optional for older read-only snapshots. */
  interface Workflows {
    resources?: Library;
  }
}
/** One modal bound to a known revision. */
export interface Panel {
  editor: Editor;
  target?: ResourceTarget;
  focusId?: string;
  host: HTMLDialogElement;
  data: Library;
  destination: HTMLSelectElement;
  write: (edit: object, message: string) => Promise<void>;
  action: (apply: () => Promise<string | void>) => void;
}

const clip = "M20 11 11 20a6 6 0 0 1-8-8L13 2a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l9-9";

/**
 * Put attachment controls beside each active document. The toolbar always opens the library.
 * @param editor - Rebuilt document with its current filter.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data.workflows?.resources;
  if (!data) return;
  toolbar("resources-open", text("resource"), clip, () => openResources(editor));
  const places =
    editor.view === "meeting"
      ? (["meeting", "note"] as const)
      : editor.view === "action"
        ? (["task"] as const)
        : [];
  for (const kind of places) {
    const target = { kind, id: editor.selected };
    const count = data.links.filter((link) => link.kind === kind && link.id === target.id).length;
    paperclip(editor, target, count);
  }
}

/**
 * Keep note attachments reachable even after the last line of note text was removed.
 * @param editor - Current document.
 * @param target - The precise owner.
 * @param count - Number of existing references.
 */
function paperclip(editor: Editor, target: ResourceTarget, count: number): void {
  const kind = target.kind;
  const name = text(({ meeting: "resMeeting", task: "resTask", note: "resNote" } as const)[kind]);
  const button = command(count ? name + " (" + count + ")" : name, () => openResources(editor, target));
  button.id = "resources-" + kind;
  icon(button, clip);
  if (count) button.append(node("span", String(count)));
  if (kind === "task") document.querySelector("#action-name")?.after(button);
  else
    document
      .querySelector(kind === "note" ? "#note h3" : "#meeting-view .agenda-eyebrow")
      ?.append(button);
  if (kind === "note" && count) document.querySelector("#note")?.removeAttribute("hidden");
}

/**
 * Offer active destinations without silently choosing one from All topics.
 * @param editor - Owning workspace.
 * @param selected - Current filter or an already chosen destination.
 * @returns Named topic picker with explicit empty state.
 */
function destination(editor: Editor, selected: string): HTMLSelectElement {
  const picker = node("select");
  picker.id = "resources-destination";
  picker.setAttribute("aria-label", text("resDestination"));
  picker.add(new Option(text("resChoose"), ""));
  for (const topic of editor.drafts.data.topics) {
    if (!topic.archived) picker.add(new Option(topic.title, topic.id));
  }
  picker.value = selected;
  if (picker.selectedIndex < 0) picker.selectedIndex = 0;
  return picker;
}

/**
 * Keep destination selection ahead of file reads and commit one complete batch.
 * @param panel - Current picker.
 * @param read - Lazy clipboard or file reader.
 */
function add(panel: Panel, read: () => Promise<ResourceInput[]>): void {
  panel.action(async () => {
    const topicId = panel.destination.value;
    if (!topicId) throw Error("resChoose");
    const items = await read();
    const title = panel.destination.selectedOptions[0].text;
    await panel.write(
      { kind: "add", topicId, items, target: panel.target },
      text("resAdded", { title }),
    );
  });
}

/**
 * Scope paste to this modal only. Native typing and paste in text controls stay untouched.
 * @param panel - Active editor and selected destination.
 * @returns Focus target for immediate keyboard paste.
 */
function intake(panel: Panel): HTMLButtonElement {
  const row = node("div", "", "resources-intake");
  const name = node("label", text("resDestination"));
  name.append(panel.destination);
  const paste = command(text("resPaste"), () => add(panel, readClipboard));
  paste.id = "resources-paste";
  const files = node("input");
  files.type = "file";
  files.id = "resources-files";
  files.multiple = true;
  files.hidden = true;
  files.onchange = () => {
    const selected = Array.from(files.files!);
    files.value = "";
    if (selected.length) add(panel, () => selectedFiles(selected));
  };
  const browse = command(text("resFilePicker"), () => {
    if (panel.destination.value) files.click();
    else
      panel.action(async () => {
        throw Error("resChoose");
      });
  });
  panel.host.onpaste = (event) => {
    if ((event.target as Element).closest("input,textarea,[contenteditable]")) return;
    event.preventDefault();
    add(panel, () => pasteEvent(event.clipboardData));
  };
  row.append(name, paste, browse, files);
  panel.host.append(row);
  return paste;
}

/**
 * Open the scoped picker after any active paragraph has finished saving.
 * @param editor - Current window.
 * @param target - Optional owner to attach to directly.
 */
export function openResources(editor: Editor, target?: ResourceTarget): void {
  if (editor.saveBeforeNavigation?.(() => openResources(editor, target))) return;
  show(editor, target, editor.topic, "");
}

/**
 * Open the exact resource in its own topic, including when outside the current filter.
 * @param editor - Current file binding.
 * @param id - Stable resource identity from the current snapshot.
 * @param preserveDraft - Leave the main editor untouched for a companion pane preview.
 */
export function openResource(editor: Editor, id: string, preserveDraft = false): void {
  if (!preserveDraft && editor.saveBeforeNavigation?.(() => openResource(editor, id))) return;
  const item = editor.drafts.data.workflows?.resources?.items.find((row) => row.id === id);
  if (!item) return status(text("mentionChanged"), true);
  show(editor, undefined, item.topicId, "", id);
}

/**
 * Rebuild a fresh library after each acknowledged write. Errors stay in the current dialog.
 * @param editor - Current window.
 * @param target - Optional paperclip owner.
 * @param selected - Last explicit destination.
 * @param message - Local confirmation after a successful operation.
 * @param focusId - Requested resource to show first, independent of title or position.
 */
function show(
  editor: Editor,
  target: ResourceTarget | undefined,
  selected: string,
  message: string,
  focusId?: string,
): void {
  const data = editor.drafts.data.workflows!.resources!;
  const host = dialog(text("resource"));
  host.classList.add("resources");
  const error = host.querySelector<HTMLElement>(".dialog-error")!;
  const notice = node(
    "p",
    message || text(editor.drafts.data.writable ? "resInput" : "resRestore"),
    "resources-message",
  );
  notice.setAttribute("role", "status");
  const picker = destination(editor, selected);
  const panel: Panel = {
    editor,
    target,
    focusId,
    host,
    data,
    destination: picker,
    write: async (edit, success) => {
      await editor.drafts.commit({ kind: "workflow", feature: "resources", edit });
      host.close();
      editor.paint();
      show(editor, target, picker.value, success);
    },
    action: (apply) =>
      void run(async () => {
        error.textContent = "";
        try {
          const result = await apply();
          if (result) notice.textContent = result;
        } catch (reason) {
          if (reason instanceof Error && reason.message === "stale_revision") {
            await editor.drafts.refresh();
            host.close();
            editor.paint();
            status(text("outdatedView"), true);
          } else
            error.textContent =
              reason instanceof Error && reason.message === "invalid_request"
                ? text("resUnsupported")
                : errorMessage(reason);
        }
      }),
  };
  const paste = editor.drafts.data.writable ? intake(panel) : undefined;
  host.append(notice);
  library(panel);
  if (focusId) host.querySelector<HTMLElement>(".resources-item")?.focus();
  else paste?.focus();
}
