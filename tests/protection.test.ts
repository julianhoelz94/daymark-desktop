/** @file Verify native chooser order and safe picker failures without collecting any secrets. */
// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { text } from "../native-ui/labels";
import { mount, protectionPicker } from "../native-ui/protection";

const invoke = vi.fn();
const bind = vi.fn();
const paint = vi.fn();
const sample = { schemaVersion: 5, writable: true, revision: 7, protected: true, hasKeys: true };
beforeEach(() => {
  vi.resetAllMocks();
  document.body.innerHTML =
    '<main id="picker"><section><p id="status"></p><button id="restore"></button><div id="file-commands"></div></section></main>';
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  invoke.mockImplementation(async (_name, { request }) => {
    const kind = request.command.kind;
    if (kind === "convert") return { location: "Saved" };
    return kind === "unlock" || kind === "recovery" ? sample : { ok: true };
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Activate a keyboard-reachable button by ID.
 * @param id - Stable control identifier.
 */
function click(id: string): void {
  document.getElementById(id)!.click();
}
/**
 * Choose a local key method without putting a path into the command.
 * @param value - Picker option.
 */
function method(value: string): void {
  const select = document.querySelector<HTMLSelectElement>("#protection-method")!;
  select.value = value;
  select.dispatchEvent(new Event("change"));
}
/** Finish the current flow and let the host release the workspace. */
async function proceed(): Promise<void> {
  click("protection-submit");
  await vi.waitFor(() => expect(document.querySelector("main")!.dataset.saving).toBeUndefined());
}
/** Inspect serialized non-secret commands. @returns Only host command payloads. */
function commands(): object[] {
  return invoke.mock.calls.map(([, args]) => JSON.parse(JSON.stringify(args.request.command)));
}
/**
 * Create a disposable editor with an optional active draft.
 * @param protectedFile - Whether local data is protected.
 * @param hasKeys - Whether transfer keys are currently attached.
 * @param dirty - Whether an editor is still waiting for a save.
 * @returns A minimal current workspace.
 */
function editor(protectedFile: boolean, hasKeys = true, dirty = false): Editor {
  return {
    drafts: { data: { ...sample, protected: protectedFile, hasKeys }, dirty },
    paint,
  } as unknown as Editor;
}

it("offers an independent recovery route and optional separate passphrase file at creation", async () => {
  protectionPicker(bind);
  click("protected-create");
  expect(document.querySelector("dialog")!.textContent).toContain(text("protectedWarning"));
  expect(document.querySelector("dialog input")).toBeNull();
  method("phrase");
  expect(document.querySelector("dialog")!.textContent).toContain(text("protectedPhraseHint"));
  await proceed();
  expect(commands()).toEqual([
    { kind: "create" },
    { kind: "passphrase" },
    { kind: "key", rotation: false },
    { kind: "recovery", rotation: false },
  ]);
  expect(bind).toHaveBeenCalledWith(sample);
});

it("recovers without a password and never exposes a failed key selection", async () => {
  protectionPicker(bind);
  click("protected-open");
  method("recovery");
  invoke.mockRejectedValueOnce("protection_key");
  await proceed();
  expect(document.querySelector(".dialog-error")!.textContent).toBe(text("protection_key"));
  expect(bind).not.toHaveBeenCalled();
  await proceed();
  expect(commands().slice(-2)).toEqual([{ kind: "open" }, { kind: "unlock", recovery: true }]);
  expect(bind).toHaveBeenCalledWith(sample);
});

it("stops a cancelled sequence without asking for the next secret", async () => {
  protectionPicker(bind);
  click("protected-create");
  invoke.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(null);
  await proceed();
  expect(commands()).toHaveLength(2);
  expect(document.querySelector(".dialog-error")!.textContent).toBe(text("protectedCancelled"));
  expect(bind).not.toHaveBeenCalled();
});

it("retains drafts and omits unsupported owners", () => {
  const app = editor(true, true, true);
  app.drafts.data.writable = false;
  mount(app);
  app.drafts.data.writable = true;
  app.drafts.data.schemaVersion = 4;
  mount(app);
  app.drafts.data.schemaVersion = 5;
  app.drafts.data.protected = undefined;
  mount(app);
  expect(document.querySelector("#protection-manage")).toBeNull();
  mount(editor(false, false, true));
  click("protection-manage");
  expect(document.querySelector("#status")!.textContent).toBe(text("protectedDrafts"));
  expect(invoke).not.toHaveBeenCalled();
});

it("rotates both destinations only on an explicit protected action", async () => {
  const app = editor(true);
  mount(app);
  click("protection-manage");
  expect(document.querySelector("#protection-load")).toBeNull();
  click("protection-rotate");
  await proceed();
  expect(commands()).toEqual([
    { kind: "rotate", expectedRevision: 7 },
    { kind: "key", rotation: true },
    { kind: "recovery", rotation: true },
  ]);
  expect(paint).toHaveBeenCalledOnce();
  expect(app.drafts.data).toBe(sample);
  expect(document.querySelector("#status")!.textContent).toBe(text("protectedDone"));
});

it.each(["prepare", "load"])("separates readable files and %s actions", async (action) => {
  mount(editor(false, false));
  click("protection-manage");
  expect(document.querySelector("#protection-convert")).toBeNull();
  click("protection-" + action);
  await proceed();
  expect(commands()[0]).toEqual({ kind: action, expectedRevision: 7 });
  if (action === "load") expect(commands()[1]).toEqual({ kind: "unlock", recovery: false });
  expect(paint).toHaveBeenCalledOnce();
});

it("exports an encrypted copy while retaining the readable source binding", async () => {
  const app = editor(false);
  mount(app);
  click("protection-manage");
  click("protection-convert");
  expect(document.querySelector("#protection-method")).toBeNull();
  await proceed();
  expect(commands()).toEqual([{ kind: "convert", expectedRevision: 7 }]);
  expect(app.drafts.data.protected).toBe(false);
  expect(paint).not.toHaveBeenCalled();
  expect(document.querySelector("#status")!.textContent).toBe(text("protectedCopied"));
});
