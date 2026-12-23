/** @file The capture chord must never shadow the palette, undo or split view. */
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  bindGlobalCapture,
  setGlobalCapture,
  captureShortcut,
  matchesCapture,
  setCaptureShortcut,
  shortcuts,
} from "../native-ui/inbox-shortcut";

/** Compose one desktop keyboard event with an optional conflicting modifier.
 * @param key - Reported key.
 * @param extra - Overrides for the Windows default.
 * @returns Synthetic key.
 */
function chord(key: string, extra: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
    ...extra,
  });
}
afterEach(() => {
  setCaptureShortcut("space");
  setGlobalCapture(undefined);
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});
it("uses the last approved shortcut, ignoring invalid values and reserved commands", () => {
  expect(matchesCapture(chord(" "))).toBe(true);
  expect(captureShortcut()).toMatch(/Space/);
  setCaptureShortcut("j");
  expect(matchesCapture(chord(" "))).toBe(false);
  expect(matchesCapture(chord("J"))).toBe(true);
  for (const key of ["k", "z", "p", "Enter", "\\"]) {
    setCaptureShortcut(key);
    expect(matchesCapture(chord(key))).toBe(false);
  }
  expect(captureShortcut()).toMatch(/J/);
});
it("respects IME composition, repeat, previously consumed shortcuts and platform modifiers", () => {
  for (const init of [
    { shiftKey: false },
    { ctrlKey: false },
    { metaKey: true },
    { isComposing: true },
    { repeat: true },
    { altKey: true },
  ])
    expect(matchesCapture(chord(" ", init))).toBe(false);
  const used = chord(" ");
  used.preventDefault();
  expect(matchesCapture(used)).toBe(false);
});
it("labels the current macOS command and requires the primary modifier", () => {
  const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  try {
    expect(captureShortcut()).toBe("⇧⌘Space");
    expect(matchesCapture(chord(" "))).toBe(false);
    expect(matchesCapture(chord(" ", { ctrlKey: false, metaKey: true }))).toBe(true);
  } finally {
    platform.mockRestore();
  }
});
it("commits only trusted device choices and keeps the previous chord on rejection", async () => {
  const invoke = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce("read_only");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML =
    '<main><span id="status"></span><button id="capture-open"></button><details></details></main>';
  try {
    shortcuts(document.querySelector("details")!);
    expect(document.getElementById("inbox-global")).toBeNull();
    const field = document.querySelector("select")!;
    for (const value of ["j", "y", "k"]) {
      field.value = value;
      field.dispatchEvent(new Event("change"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(field.value).toBe("j");
      expect(captureShortcut()).toBe("Ctrl+Shift+J");
      expect(document.querySelector("button")!.getAttribute("aria-keyshortcuts")).toBe(
        "Control+Shift+J",
      );
      expect(field.disabled).toBe(false);
    }
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][1].request).toEqual({
      kind: "tabs",
      edit: { kind: "shortcut", value: "j" },
    });
  } finally {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  }
});
it("opts into the reviewed chord for this session only and disables edits until released", async () => {
  const invoke = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML = '<main><span id="status"></span><details></details></main>';
  setGlobalCapture(false);
  setCaptureShortcut("y");
  const host = document.querySelector("details")!;
  shortcuts(host);
  const option = document.querySelector("input")!;
  const field = document.querySelector("select")!;
  expect(option.checked).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  option.click();
  option.click();
  expect(field.disabled).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0][1].request).toEqual({
    kind: "tabs",
    edit: { kind: "globalCapture", value: "y", enabled: true },
  });
  expect(field.disabled).toBe(true);
  expect(option.checked).toBe(true);
  field.dispatchEvent(new Event("change"));
  expect(invoke).toHaveBeenCalledTimes(1);
  host.replaceChildren();
  shortcuts(host);
  expect(document.querySelector("input")!.checked).toBe(true);
  expect(host.textContent).toContain("last active Daymark window");
  document.querySelector("input")!.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(invoke.mock.calls[1][1].request.edit.enabled).toBe(false);
  expect(document.querySelector("select")!.disabled).toBe(false);
});
it("restores the previous state when the system or another window refuses a shortcut", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce("capture_changed")
    .mockRejectedValueOnce("repository_busy");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML = '<main><span id="status"></span><details></details></main>';
  setGlobalCapture(false);
  shortcuts(document.querySelector("details")!);
  for (const detail of ["could not register", "shortcut changed", "in progress"]) {
    document.querySelector("input")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector("input")!.checked).toBe(false);
    expect(document.querySelector("select")!.disabled).toBe(false);
    expect(document.getElementById("status")!.textContent).toContain(detail);
  }
});
it("handles an OS activation once through the current window without accepting a payload", () => {
  document.body.innerHTML = '<main><span id="status"></span></main>';
  bindGlobalCapture();
  bindGlobalCapture();
  const event = new CustomEvent("daymark-capture", {
    detail: { body: "untrusted", repositoryId: "foreign" },
  });
  window.dispatchEvent(event);
  expect(document.getElementById("status")!.textContent).toContain("writable repository");
  const open = vi.fn();
  const add = document.createElement("button");
  add.id = "capture-open";
  add.onclick = open;
  document.querySelector("main")!.append(add);
  window.dispatchEvent(event);
  expect(open).toHaveBeenCalledTimes(1);
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.querySelector("main")!.append(dialog);
  window.dispatchEvent(event);
  dialog.remove();
  document.querySelector("main")!.dataset.saving = "true";
  window.dispatchEvent(event);
  expect(open).toHaveBeenCalledTimes(1);
});

it("keeps letters local on Mac and leaves QWERTZ Redo available", async () => {
  const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(true);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML = '<main><span id="status"></span><details></details></main>';
  try {
    setGlobalCapture(false);
    setCaptureShortcut("y");
    shortcuts(document.querySelector("details")!);
    const toggle = document.querySelector("input")!;
    const field = document.querySelector("select")!;
    const mac = { ctrlKey: false, metaKey: true };
    expect(matchesCapture(chord("Z", { ...mac, code: "KeyY" }))).toBe(false);
    expect(matchesCapture(chord("Y", { ...mac, code: "KeyZ" }))).toBe(true);
    expect(toggle.disabled).toBe(true);
    toggle.click();
    expect(invoke).not.toHaveBeenCalled();
    for (const value of ["j", "space"]) {
      field.value = value;
      field.dispatchEvent(new Event("change"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(field.disabled).toBe(false);
      expect(toggle.disabled).toBe(value !== "space");
      expect(document.getElementById("inbox-shortcut-hint")!.textContent?.includes("⇧⌘Space")).toBe(
        value !== "space",
      );
    }
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invoke.mock.calls.map((call) => call[1].request.edit)).toEqual([
      { kind: "shortcut", value: "j" },
      { kind: "shortcut", value: "space" },
      { kind: "globalCapture", value: "space", enabled: true },
    ]);
    expect(toggle.checked).toBe(true);
  } finally {
    platform.mockRestore();
  }
});
