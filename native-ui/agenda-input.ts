/** @file Save the active document line after a pause. Keep composing text and local drafts intact. */
import type { Editor } from "./editor";
import { busy, element, status } from "./elements";
import { text } from "./labels";

/** A line in the meeting document or the optional initial title. */
type Line = HTMLTextAreaElement | HTMLInputElement;

/**
 * Move between answers only at the two ends of the current selection.
 * @param event - Unmodified keyboard input.
 * @param field - Active line.
 * @returns The next line at a paragraph boundary.
 */
function adjacent(event: KeyboardEvent, field: Line): string | undefined {
  if (field.selectionStart !== field.selectionEnd) return;
  const up = event.key === "ArrowUp" && field.selectionStart === 0;
  const down = event.key === "ArrowDown" && field.selectionEnd === field.value.length;
  if (!up && !down) return;
  const rows = Array.from(document.querySelectorAll<HTMLElement>(".agenda-row"));
  const stops = [...rows.map((row) => "add-reply-" + row.dataset.id), "add-point"];
  const at = stops.indexOf(field.id);
  if (at < 0) return;
  const next = stops[at + (up ? -1 : 1)];
  if (next) {
    event.preventDefault();
    return next;
  }
}

/**
 * Intercept a navigation click while a valid line still needs a commit. Detaching a tab
 * intentionally moves its draft as-is, so it remains separate from document navigation.
 * @param field - Active document line.
 * @param ready - Whether the line can be committed.
 * @param leave - Commit and resume a command after acknowledgement.
 */
function beforeAction(field: Line, ready: () => boolean, leave: (resume: () => void) => void): void {
  const page = field.closest("main")!;
  page.addEventListener(
    "click",
    (event) => {
      const target = (event.target as Element).closest<HTMLElement>("button,[data-write]");
      if (
        !target?.id ||
        !ready() ||
        target.closest(
          "dialog,form,.draft-conflict,#tabs,#preview,#search-panel,#layout-pane,[data-preserve-draft],#inbox-slot,#search-shortcut,.mention-picker",
        ) ||
        target.id.startsWith("remove-reply-")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      leave(() => element(target.id)?.click());
    },
    true,
  );
}

/**
 * Defer an advance requested during a background write to the acknowledged block.
 * @param form - Live composer.
 * @param event - Unmodified key from the editor.
 * @returns Whether navigation must wait for the pending response.
 */
function defer(form: HTMLFormElement, event: KeyboardEvent): boolean {
  if (!busy()) return false;
  if (event.key === "Enter") {
    event.preventDefault();
    form.dataset.advance = "true";
  }
  return true;
}

/**
 * Transfer any new text typed while an earlier version was being committed.
 * @param field - Still-live control from the previous render.
 * @param line - New control bound to the acknowledged ID.
 */
function carry(field: Line, line: Line): void {
  line.value = field.value;
  line.dispatchEvent(new Event("input", { bubbles: true }));
  if (field.form!.dataset.advance) queueMicrotask(() => line.form!.requestSubmit());
}

/**
 * Bind debounced commit and keyboard navigation. Restore selection when the same block is
 * saved in place, including the first time a new line acquires its permanent ID.
 * @param editor - Active workspace.
 * @param field - Live document line.
 * @param owner - Record owning the checkpoint.
 * @param back - Escape destination in the document.
 * @returns Callback to repaint after commit or a stale write.
 */
export function autosave(editor: Editor, field: Line, owner: string, back: string) {
  const form = field.form!;
  let composing = false;
  let edited = false;
  let submitted = "";
  let timer = 0;
  let automatic = false;
  let resume: (() => void) | undefined;
  /** Check that the edit is valid and still visible. @returns Whether to commit automatically. */
  const ready = () =>
    edited &&
    !composing &&
    field.isConnected &&
    !form.querySelector(".draft-conflict") &&
    editor.drafts.hasDraft(form.id, owner) &&
    (!!field.value.trim() || ["meeting-note", "meeting-decision"].includes(field.id));
  /** Commit the visible block. @param auto - Keep editing in place. @param after - Optional navigation to resume. */
  const submit = (auto: boolean, after?: () => void) => {
    window.clearTimeout(timer);
    delete form.dataset.pending;
    if (auto) form.dataset.background = field.id;
    else delete form.dataset.background;
    submitted = field.value;
    automatic = auto;
    resume = after;
    form.requestSubmit();
  };
  /** Replace the previous timer whenever new input arrives. */
  const schedule = () => {
    edited = true;
    form.dataset.pending = "true";
    window.clearTimeout(timer);
    if (composing) return;
    timer = window.setTimeout(() => {
      if (ready() && !busy() && !field.hasAttribute("aria-activedescendant")) {
        const dialog = document.querySelector("dialog[open]");
        if (dialog) {
          dialog.addEventListener("close", schedule, { once: true });
          return;
        }
        status(text("noteSaving"));
        submit(true);
      }
    }, 1100);
  };
  if (editor.rearm === field.id) schedule();
  form.addEventListener("input", schedule);
  field.addEventListener("mentions-closed", schedule);
  field.addEventListener("compositionstart", () => {
    field.dataset.composing = "true";
    composing = true;
    window.clearTimeout(timer);
  });
  field.addEventListener("compositionend", () => {
    delete field.dataset.composing;
    composing = false;
    schedule();
  });
  field.onkeydown = (event: KeyboardEvent) => {
    if (
      event.isComposing ||
      composing ||
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    if (defer(form, event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      submit(false);
    } else if (event.key === "Escape") {
      event.preventDefault();
      window.clearTimeout(timer);
      edited = false;
      delete form.dataset.pending;
      editor.writing = "";
      if (field.id === "meeting") element(back).focus();
      else editor.paint(back);
    } else {
      const next = adjacent(event, field);
      if (next) {
        /** Reopen the adjacent line after any current changes are acknowledged. */
        const move = () => {
          editor.writing = next;
          editor.paint(next);
        };
        if (ready()) submit(false, move);
        else move();
      }
    }
  };
  // Sidebar destinations can disappear after a redraw, for example a paged result.
  // Resume from the saved identity instead of looking for its old button.
  editor.saveBeforeNavigation = (resume) => {
    if (!ready()) return false;
    submit(false, resume);
    return true;
  };
  beforeAction(field, ready, (after) => submit(false, after));
  return (advance: string, inline: string, committed: boolean) => {
    const changed = submitted !== field.value;
    const continuing = automatic && (!form.dataset.advance || changed);
    const edit = committed ? (continuing ? inline : advance) : field.id;
    if (committed && automatic && field.id.startsWith("add-reply-")) editor.continuing = inline;
    editor.writing = edit;
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
    editor.paint(edit);
    const line = element<Line>(edit);
    if (continuing && line?.setSelectionRange) {
      if (changed && committed) carry(field, line);
      line.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? "none");
      line.scrollTop = scrollTop;
    }
    if (committed && resume) queueMicrotask(resume);
  };
}
