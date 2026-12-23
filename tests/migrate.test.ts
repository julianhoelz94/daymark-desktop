/** @file Consent, file selection, typed reconciliation choices and safe renderer output. */
// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { mount } from "../native-ui/migrate";
import { element } from "../native-ui/elements";

const invoke = vi.fn();
const show = vi.fn();
const preview = {
  token: "opaque",
  fingerprint: "a".repeat(64),
  store: "markdown",
  compare: false,
  counts: { task: 2, goal: 1, meeting_task: 1 },
  names: { art: "<b>Art</b>", print: "Print", skip: "" },
  folders: { art: "Art", print: "Print", skip: "Skip" },
  topics: { art: { task: 2 } },
  mapping: { "topic/Art": "art" },
  boards: [{ topicId: "art", title: "Layout" }],
  warnings: [{ reason: "inactive", location: "<img src=x>" }],
};
const comparison = {
  ...preview,
  compare: true,
  warnings: [],
  changes: [
    {
      kind: "conflict",
      required: true,
      field: "title",
      key: "task/1",
      base: "A",
      source: "B",
      pilot: "C",
    },
    {
      kind: "pilotAdded",
      required: false,
      field: "",
      key: "task/2",
      base: null,
      source: null,
      pilot: { title: "D" },
    },
  ],
};

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.replaceChildren(document.createElement("main"));
  for (const id of ["status", "file-commands"]) {
    const el = document.createElement("div");
    el.id = id;
    document.querySelector("main")!.append(el);
  }
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Mount one synthetic workspace.
 * @param options - Optional file capabilities.
 * @param dirty - Whether an unsent draft is present.
 */
function setup(options: object = {}, dirty = false): void {
  mount({
    show,
    drafts: {
      dirty,
      data: {
        schemaVersion: 5,
        writable: true,
        revision: 7,
        topics: [{ id: "art", title: "Art" }],
        ...options,
      },
    },
  } as unknown as Editor);
}

/** Wait for the serialized queue.
 * @param id - Stable control name.
 * @param out - Next optional native reply.
 */
async function click(id: string, out?: unknown): Promise<void> {
  if (out !== undefined) invoke.mockResolvedValueOnce(out);
  element("migrate-" + id).click();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Read the renderer envelope after validation.
 * @returns Nested migration command.
 */
function command() {
  return invoke.mock.lastCall![1].request.command;
}

it("does no work on mount and protects unavailable repositories and drafts", async () => {
  for (const data of [{ schemaVersion: 4 }, { writable: false }, { trial: {} }, { protected: true }])
    setup(data);
  expect(element("migrate-open")).toBeNull();
  setup({}, true);
  await click("open");
  expect(element("status").textContent).toMatch(/draft/);
  expect(invoke).not.toHaveBeenCalled();
});

it("requires a source choice, correction review and explicit permission for omissions", async () => {
  setup();
  await click("open");
  await click("inspect", null);
  expect(command()).toEqual({ kind: "inspect", compare: false, expectedRevision: 7 });
  await click("inspect", { ...preview, store: "" });
  await click("markdown", preview);
  expect(command()).toEqual({ kind: "review", token: "opaque", store: "markdown", names: {} });
  expect(document.querySelector("img,b")).toBeNull();
  const field = document.querySelector<HTMLInputElement>("details input")!;
  field.value = "Arts";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await click("consent");
  await click("omissions");
  expect(element<HTMLButtonElement>("migrate-approve").disabled).toBe(true);
  await click("update", { ...preview, token: "edited" });
  expect(command().names.art).toBe("Arts");
  await click("consent");
  expect(element<HTMLButtonElement>("migrate-approve").disabled).toBe(true);
  await click("omissions");
  await click("approve", { ...preview, token: undefined, verifiedRows: 7, verifiedCounts: { task: 2 } });
  expect(command()).toEqual({
    kind: "import",
    token: "edited",
    consent: true,
    omissions: true,
    decisions: {},
  });
  expect(document.querySelector(".migrate-result")!.textContent).toContain("7");
  await click("defer");
  expect(command().kind).toBe("import");
});

it("never guesses a conflict side and retains the visible receipt", async () => {
  setup();
  await click("open");
  await click("compare", comparison);
  await click("consent");
  const select = document.querySelector<HTMLSelectElement>("dialog select")!;
  expect(select.value).toBe("");
  expect(element<HTMLButtonElement>("migrate-approve").disabled).toBe(true);
  select.value = "pilot";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await click("approve", {
    ...comparison,
    token: undefined,
    decisions: { 0: "pilot" },
    originals: "Safety copies",
    verifiedRows: 4,
  });
  expect(command()).toEqual({
    kind: "reconcile",
    token: "opaque",
    consent: true,
    omissions: false,
    decisions: { 0: "pilot" },
  });
  expect(document.querySelector("dialog")!.textContent).toContain("Safety copies");
  expect(document.querySelector("dialog select")).toBeNull();
});

it("cancels the host capability after deferral or a late result", async () => {
  setup();
  await click("open");
  await click("inspect", { ...preview, store: "" });
  await click("sqlite", preview);
  expect(command().store).toBe("sqlite");
  await click("defer");
  expect(command()).toEqual({ kind: "cancel", token: "opaque" });
  await click("open");
  invoke.mockImplementationOnce(async () => {
    document.querySelector("dialog")!.remove();
    return preview;
  });
  invoke.mockRejectedValueOnce("migration_review");
  await click("inspect");
  expect(command().kind).toBe("cancel");
});

it("supports persisted reports and explains failures without exposing native paths", async () => {
  setup();
  await click("open");
  invoke.mockRejectedValueOnce("migration_baseline");
  await click("report");
  expect(document.querySelector(".dialog-error")!.textContent).toMatch(/pilot/);
  await click("report", { ...preview, token: undefined, verifiedRows: 4 });
  expect(command()).toEqual({ kind: "report" });
  expect(document.querySelector(".migrate-result")).toBeTruthy();
  document.querySelector<HTMLButtonElement>("dialog.migrate > div > button")!.click();
  expect(show).toHaveBeenCalledWith("board");
});
