/** @file Shared meeting controls and explicit, revision-pinned dialog submissions. */
import { send, type Workspace } from "./bridge";
import { mutationId } from "./drafts";
import type { Editor } from "./editor";
import { run, status } from "./elements";
import { command, dialog } from "./features";
import { calendarDay, errorMessage, text, type Label } from "./labels";

/** Template wording stored at one point in time. */
interface Wording {
  title: string;
  guidance: string;
  category: string;
  version: number;
}

/** A reusable question with an independent identity and archive state. */
export interface Template extends Wording {
  id: string;
  archived: boolean;
}

/** Meeting records include optional dates for legacy content. */
export type Meeting = Workspace["meetings"][number];

/** Persisted provenance and schedule metadata. */
export interface Book {
  templates: Template[];
  citations: (Wording & { pointId: string; templateId: string })[];
  origins: { pointId: string; sourceId: string; rootId: string; destinationId: string }[];
  series: { meetingId: string; seriesId: string; originalDay: string; cadence: string }[];
}

declare module "./bridge" {
  /** Optional for older read-only snapshots. */
  interface Workflows {
    sessionbook?: Book;
  }
}

/**
 * Distinguish even same-day, same-title meetings.
 * @param data - Live records.
 * @param item - Exact meeting.
 * @returns Topic, title, German date and a short identifier.
 */
export function caption(data: Workspace, item: Meeting): string {
  const topic = data.topics.find((t) => t.id === item.topicId)!;
  return [
    topic.title,
    item.title,
    item.day ? calendarDay(item.day) : text("sbNoDay"),
    item.id.slice(0, 8),
  ].join(" · ");
}

/**
 * Make one named control without changing the enclosing form's submit action.
 * @param id - Stable control identity.
 * @param name - Localized action.
 * @param action - Result of explicit activation.
 * @returns Focusable button.
 */
export function button(id: string, name: string, action: () => void): HTMLButtonElement {
  const node = command(name, action);
  node.id = id;
  return node;
}

/**
 * Open a cancellable panel with an inline error area.
 * @param key - Title in the user's language.
 * @returns Modal container.
 */
export function panel(key: Label): HTMLDialogElement {
  const box = dialog(text(key));
  box.classList.add("sessionbook");
  const error = box.querySelector<HTMLElement>(".dialog-error")!;
  error.classList.add("session-error");
  return box;
}

/**
 * Add a labelled input, including a linked label for keyboard and screen readers.
 * @param parent - Panel or group.
 * @param id - Local identity.
 * @param key - Accessible field label.
 * @param kind - Native control.
 * @returns Empty native field.
 */
export function field<K extends "input" | "select" | "textarea">(
  parent: HTMLElement,
  id: string,
  key: Label,
  kind: K,
): HTMLElementTagNameMap[K] {
  const group = document.createElement("div");
  group.className = "session-field";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = text(key);
  const control = document.createElement(kind);
  control.id = id;
  group.append(label, control);
  parent.append(group);
  return control;
}

/**
 * Label one checkbox with its selection text.
 * @param parent - Question or date list.
 * @param name - Display text.
 * @param checked - Initial selection.
 * @returns Native checkbox.
 */
export function toggle(parent: HTMLElement, name: string, checked: boolean): HTMLInputElement {
  const label = document.createElement("label");
  label.className = "session-check";
  const node = document.createElement("input");
  node.type = "checkbox";
  node.checked = checked;
  label.append(node, name);
  parent.append(label);
  return node;
}

/** Keep transient replay identities attached to the live dialog only. */
const attempts = new WeakMap<HTMLDialogElement, { intent: string; id: string }>();

/**
 * Keep one replay identity as long as a pending intent remains unchanged.
 * @param editor - Current workspace.
 * @param box - Modal retaining the submitted fields on error.
 * @param edit - Domain command with explicit stable IDs.
 * @param saved - Optional navigation after acknowledgement.
 * @param stale - Rebuild a preview after a revision conflict.
 */
export function commit(
  editor: Editor,
  box: HTMLDialogElement,
  edit: object,
  saved?: (result: Workspace) => void,
  stale?: (data: Workspace) => void,
): void {
  if (!box.open || !box.isConnected) return;
  void run(async () => {
    const expectedRevision = editor.drafts.data.revision;
    const intent = JSON.stringify({ expectedRevision, edit });
    const prior = attempts.get(box);
    const retry = prior?.intent === intent;
    const id = retry ? prior.id : mutationId();
    attempts.set(box, { intent, id });
    const error = box.querySelector<HTMLElement>(".session-error")!;
    try {
      const data = await send({
        kind: "execute",
        command: {
          version: 1,
          kind: "workflow",
          feature: "sessionbook",
          edit,
          mutationId: id,
          expectedRevision,
        },
      });
      editor.drafts.data = data;
      if (retry) await editor.drafts.refresh();
      box.close();
      if (saved) saved(data);
      else editor.paint("meeting-name");
    } catch (reason) {
      error.textContent = errorMessage(reason);
      if (reason instanceof Error && reason.message === "stale_revision") {
        await editor.drafts.refresh();
        if (stale) stale(editor.drafts.data);
        else {
          editor.paint();
          status(text("outdatedView"), true);
        }
      }
    }
  });
}
