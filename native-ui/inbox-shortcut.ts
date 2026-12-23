/** @file Capture shortcuts are an explicit list of device choices, separate from portable content. */
import { send } from "./bridge";
import { busy, status } from "./elements";
import { text, errorMessage } from "./labels";
import { node } from "./week-controls";

const choices = ["space", "j", "y"];
let active = "space";

/** Determine the primary modifier on this platform.
 * @returns True on macOS.
 */
function mac(): boolean {
  return navigator.platform.startsWith("Mac");
}

/** Name the selected shortcut on the current keyboard layout.
 * @param value - Approved device preference.
 * @returns A keyboard label.
 */
function caption(value: string): string {
  return text(mac() ? "inboxCommand" : "inboxControl", {
    key: value === "space" ? text("inboxSpace") : value.toUpperCase(),
  });
}

/** Expose the assignment for command discovery.
 * @returns Localized chord for this window.
 */
export function captureShortcut(): string {
  return caption(active);
}

/** Match a foreground command only. Keep other modifiers and IME sequences available.
 * @param event - Keydown in the active app window.
 * @returns Whether this is the currently assigned shortcut.
 */
export function matchesCapture(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat || !event.shiftKey || event.altKey)
    return false;
  if (event.ctrlKey === event.metaKey || event.metaKey !== mac()) return false;
  return event.key.toLowerCase() === (active === "space" ? " " : active);
}

/** Keep the sidebar's tooltip and screen-reader shortcut in sync across open windows.
 * @param value - Value returned by the trusted device preferences.
 */
export function setCaptureShortcut(value: string): void {
  if (!choices.includes(value)) return;
  active = value;
  refreshShortcut();
}

/** Refresh an already mounted button after an app-wide preference change. */
export function refreshShortcut(): void {
  const control = document.getElementById("capture-open");
  if (control) {
    control.title = text("inboxCaptureHint", { shortcut: caption(active) });
    control.setAttribute(
      "aria-keyshortcuts",
      (mac() ? "Meta" : "Control") + "+Shift+" + (active === "space" ? "Space" : active.toUpperCase()),
    );
  }
}

/** Change the device preference or the explicit system registration, never both.
 * @param value - Reviewed key, checked again by the native service.
 * @param registration - Requested OS state, omitted when changing just the key.
 * @returns Localized confirmation after the host accepts the exact choice.
 */
async function applyPreference(value: string, registration?: boolean): Promise<string> {
  if (!choices.includes(value)) throw Error("invalid_request");
  if (registration === undefined) {
    await send({ kind: "tabs", edit: { kind: "shortcut", value } });
    setCaptureShortcut(value);
    return text("inboxShortcutSaved");
  }
  const response = await send({
    kind: "tabs",
    edit: { kind: "globalCapture", enabled: registration, value },
  });
  if (response !== registration) throw Error("capture_unavailable");
  setGlobalCapture(registration);
  return text(registration ? "inboxGlobalOn" : "inboxShortcutHint");
}

/** Explain contention between windows without suggesting an unrelated file lock.
 * @param error - Redacted native rejection.
 * @returns Localized recovery hint.
 */
function preferenceError(error: unknown): string {
  const occupied = error instanceof Error && error.message === "repository_busy";
  return occupied ? text("inboxBusy") : errorMessage(error);
}

/** macOS registers fixed letter positions, which can overlap Redo on a different keyboard.
 * @param toggle - System capture control for native desktop builds.
 * @param hint - Explanation beside this control.
 * @param saved - Include confirmation after a successful preference change.
 */
function updateToggle(toggle: HTMLInputElement, hint: HTMLElement, saved = false): void {
  toggle.checked = !!system;
  toggle.disabled = !system && mac() && active !== "space";
  if (toggle.disabled)
    hint.textContent = (saved ? text("inboxShortcutSaved") + " " : "") + text("capture_mac_space");
}

/** Keep registration and device preference changes mutually exclusive.
 * @param field - Selected accelerator.
 * @param toggle - Optional host registration.
 * @param feedback - Accessible outcome.
 * @param source - Activated control.
 */
async function change(
  field: HTMLSelectElement,
  toggle: HTMLInputElement | undefined,
  feedback: HTMLElement,
  source: HTMLSelectElement | HTMLInputElement,
): Promise<void> {
  if (source.disabled) return;
  const value = field.value;
  field.disabled = true;
  if (toggle) toggle.disabled = true;
  let saved = false;
  try {
    const registration = toggle === source ? toggle.checked : undefined;
    feedback.textContent = await applyPreference(value, registration);
    saved = true;
    if (source.isConnected) status("");
  } catch (error) {
    if (source.isConnected) status(preferenceError(error), true);
  } finally {
    field.value = active;
    field.disabled = !!system;
    if (toggle) updateToggle(toggle, feedback, saved);
    if (source.isConnected) source.focus();
  }
}

/** Append the current preference without accepting arbitrary key chords.
 * @param host - Settings area in the Inbox.
 */
export function shortcuts(host: HTMLElement): void {
  const label = node("label", text("inboxShortcut"));
  const field = node("select");
  field.id = "inbox-shortcut";
  field.setAttribute("aria-describedby", "inbox-shortcut-hint");
  label.htmlFor = field.id;
  for (const value of choices) field.add(new Option(caption(value), value));
  field.value = active;
  field.disabled = !!system;
  const hint = node("small", text(system ? "inboxGlobalOn" : "inboxShortcutHint"));
  hint.id = "inbox-shortcut-hint";
  hint.setAttribute("role", "status");
  const toggle = system === undefined ? undefined : node("input");
  field.onchange = () => void change(field, toggle, hint, field);
  host.append(label, field);
  if (toggle) {
    toggle.id = "inbox-global";
    toggle.type = "checkbox";
    updateToggle(toggle, hint);
    toggle.setAttribute("aria-describedby", hint.id);
    toggle.onchange = () => void change(field, toggle, hint, toggle);
    const option = node("label", text("inboxGlobal"), "inbox-global-option");
    option.prepend(toggle);
    host.append(option);
  }
  host.append(hint);
  refreshShortcut();
}

let system: boolean | undefined;

/** Apply the current process's opt-in state. Non-native hosts omit this capability.
 * @param enabled - Whether the OS registration is active, or undefined without support.
 */
export function setGlobalCapture(enabled: boolean | undefined): void {
  system = enabled;
}

/** Attach one listener to this window. Rebinding after a file switch never accumulates handlers. */
export function bindGlobalCapture(): void {
  window.addEventListener("daymark-capture", openCurrent);
}

/** A payload-free native notification can only open this window's blank, bound composer. */
function openCurrent(): void {
  if (busy() || document.querySelector("dialog[open], [data-composing=true], .mention-picker")) return;
  const button = document.getElementById("capture-open");
  if (button) button.click();
  else if (document.getElementById("status")) status(text("inboxClosed"), true);
}
