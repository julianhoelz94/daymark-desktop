/** @file Bind the trusted desktop template and display untrusted data as text only. */
import { errorMessage, label, type Label } from "./labels";

/**
 * Resolve an element from the active screen, never a hidden template or detached preview.
 * @param id - Stable element ID.
 * @returns Control from the current screen.
 */
export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/**
 * Replace the active screen with a fresh workspace and localize all static controls.
 * @returns Detached previous screen, including unsent form data.
 */
export function workspace(): HTMLElement {
  const previous = document.querySelector("main")!;
  const view = element<HTMLTemplateElement>("workspace").content.cloneNode(true) as DocumentFragment;
  for (const node of view.querySelectorAll<HTMLElement>("[data-label]")) {
    label(node, node.dataset.label as Label);
    if (node.matches("#tools span, .icon span")) node.parentElement!.title = node.textContent!;
  }
  previous.replaceWith(view);
  fileOptions();
  return previous;
}

/**
 * Update the visible live region.
 * @param message - Localized status or recovery instruction.
 * @param error - Draw attention to a failure.
 */
export function status(message: string, error = false): void {
  const node = element("status");
  node.textContent = message;
  node.classList.toggle("error", error);
  const alert = document.querySelector<HTMLElement>("dialog[open]:last-of-type .dialog-error");
  if (alert) alert.textContent = error ? message : "";
  if (error) node.scrollIntoView?.({ block: "nearest" });
}

/**
 * Pause commands outside the paragraph being saved, leaving ordinary text input live.
 * @param screen - Workspace being updated.
 * @param line - Current writing position, if a background save.
 * @returns Siblings to enable again if a write fails.
 */
function pause(screen: HTMLElement, line?: HTMLElement): HTMLElement[] {
  if (!line) return [screen];
  const paused: HTMLElement[] = [];
  for (let node = line; node !== screen; node = node.parentElement!) {
    for (const child of node.parentElement!.children) {
      if (child instanceof HTMLElement && child !== node && !child.inert) paused.push(child);
    }
  }
  return paused;
}

/** Check for manual and background writes. @returns Whether another operation owns this view. */
export function busy(): boolean {
  const page = document.querySelector("main");
  return !!(page?.inert || page?.dataset.saving);
}

/**
 * Allow one host operation per screen. Cancellation and failures retain the form and focus.
 * @param action - Serialized operation, which may replace the active screen.
 * @param line - Active text control to keep usable during an automatic save.
 */
export async function run(action: () => Promise<void>, line?: HTMLElement): Promise<void> {
  const screen = document.querySelector("main")!;
  if (busy()) return;
  const previous = document.activeElement as HTMLElement;
  const paused = pause(screen, line);
  screen.dataset.saving = "true";
  for (const node of paused) node.inert = true;
  try {
    await action();
  } catch (error) {
    status(errorMessage(error), true);
  } finally {
    delete screen.dataset.saving;
    for (const node of paused) node.inert = false;
    if (screen.isConnected) previous.focus({ preventScroll: true });
  }
}

/**
 * Assign a form-independent button handler.
 * @param id - Target control.
 * @param action - Operation triggered by activation.
 */
export function click(id: string, action: () => Promise<void>): void {
  element(id).onclick = () => run(action);
}

/** Keep secondary file commands off the toolbar and restore focus after a dismissal. */
function fileOptions(): void {
  const area = element<HTMLDetailsElement>("file-actions");
  const trigger = element("file-options");
  const page = area.closest("main")!;
  /** Return to the visible menu trigger before any modal operation. */
  const close = () => {
    area.open = false;
    trigger.focus();
  };
  area.onkeydown = (event) => {
    if (event.key === "Escape" && area.open) {
      event.preventDefault();
      close();
    }
  };
  element("file-commands").addEventListener(
    "click",
    (event) => {
      if ((event.target as Element).closest("button:not(#version)")) close();
    },
    true,
  );
  for (const name of ["pointerdown", "focusin"]) {
    page.addEventListener(name, (event) => {
      if (area.open && !area.contains(event.target as Node)) area.open = false;
    });
  }
}
