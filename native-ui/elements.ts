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
  for (const node of view.querySelectorAll<HTMLElement>("[data-label]"))
    label(node, node.dataset.label as Label);
  previous.replaceWith(view);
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
  if (error) node.scrollIntoView?.({ block: "nearest" });
}

/**
 * Allow one host operation per screen. Cancellation and failures retain the form and focus.
 * @param action - Serialized operation, which may replace the active screen.
 */
export async function run(action: () => Promise<void>): Promise<void> {
  const screen = document.querySelector("main")!;
  if (screen.inert) return;
  const previous = document.activeElement as HTMLElement;
  screen.inert = true;
  try {
    await action();
  } catch (error) {
    status(errorMessage(error), true);
  } finally {
    screen.inert = false;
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
