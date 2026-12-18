/** @file Session reveal, keyboard-safe consent and ordinary return from an offline trial. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { element } from "../native-ui/elements";
import type { Editor } from "../native-ui/editor";
import type { TrialPreview } from "../native-ui/trial";

const invoke = vi.fn();
const open = vi.fn();
const blank: Workspace = {
  fileName: "Original.daymark",
  writable: true,
  schemaVersion: 3,
  repositoryId: "source",
  revision: 0,
  topics: [],
  topicIds: [],
  meetings: [],
  points: [],
  replies: [],
  tasks: [],
  links: [],
  occurrences: [],
};
const recipe = { version: 1, anchor: "2028-02-29", seed: "a".repeat(32) };
const review: TrialPreview = {
  ...recipe,
  token: "host-only",
  source: "<b>Original</b>.daymark",
  target: "Trial.daymark",
  backup: "Keep.daymark-backup",
  counts: { topic: 2, resource: 1 },
};
const saved: Workspace = {
  ...blank,
  repositoryId: "new",
  fileName: "Trial.daymark",
  revision: 1,
  trial: { ...recipe, initialRevision: 1, batchId: "local" },
};
const page = new DOMParser().parseFromString(readFileSync("native-ui/index.html", "utf8"), "text/html");

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset().mockResolvedValue(null);
  open.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.replaceChildren(
    ...Array.from(page.body.children, (child) => document.importNode(child, true)),
  );
  if (!HTMLDialogElement.prototype.showModal)
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
});
afterEach(() => vi.unstubAllGlobals());

/**
 * Exercise the production workspace template with a lightweight read-only editor context.
 * @param data - Synthetic snapshot.
 * @param dirty - Whether a draft would be lost on switch.
 */
async function mount(data = blank, dirty = false): Promise<void> {
  const { workspace } = await import("../native-ui/elements");
  const { trial } = await import("../native-ui/trial");
  workspace();
  trial({ drafts: { data, dirty } } as Editor, open);
}

/** Reveal using semantic activations. Keyboard activation is exercised in Playwright. */
function reveal(): void {
  for (let n = 0; n < 6; n++) element("version").click();
  expect(element("trial-preview")).toBeNull();
  element("version").click();
  expect(element("trial-preview")).toBeTruthy();
}

/** Wait until the serialized renderer operation has completed. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.querySelector("main")!.inert).toBeFalsy();
}

/**
 * Send a synthetic host reply to exactly one operation.
 * @param id - Stable control ID.
 * @param result - The host response or cancellation.
 */
async function activate(id: string, result: unknown = null): Promise<void> {
  invoke.mockResolvedValueOnce(result);
  element(id).click();
  await settle();
}

/** Inspect the last WebView request. @returns Captured request with no file path. */
function request() {
  return invoke.mock.lastCall![1].request;
}

it("reveals once without IPC, focuses Cancel, escapes safely and keeps the seed out of the renderer's request", async () => {
  await mount();
  reveal();
  element("version").click();
  expect(document.querySelectorAll("#trial-preview")).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalled();
  await activate("trial-preview", review);
  expect(request()).toEqual({
    kind: "trialPreview",
    command: { anchor: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) },
  });
  expect(document.activeElement?.id).toBe("trial-cancel");
  expect(element("trial-recipe").textContent).toContain("29.02.2028");
  const dialog = document.querySelector("dialog")!;
  expect(dialog.querySelector("b")).toBeNull();
  for (const item of [review.source, review.target, review.backup, "Topics 2", "Resources 1"])
    expect(dialog.textContent).toContain(item);
  expect(element<HTMLInputElement>("trial-ack").checked).toBe(false);
  expect(element<HTMLButtonElement>("trial-confirm").disabled).toBe(true);
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  await settle();
  expect(request()).toEqual({ kind: "trialCancel" });
  expect(document.querySelector("dialog")).toBeNull();
  expect(open).not.toHaveBeenCalled();
  await mount();
  expect(element("trial-preview")).toBeTruthy();
});

it("requires a fresh acknowledgement for replay and never forwards file paths", async () => {
  await mount();
  reveal();
  element<HTMLInputElement>("trial-day").value = "29.02.2028";
  element<HTMLInputElement>("trial-seed").value = recipe.seed;
  await activate("trial-replay", review);
  expect(request()).toEqual({ kind: "trialPreview", command: recipe });
  element("trial-ack").click();
  expect(element<HTMLButtonElement>("trial-confirm").disabled).toBe(false);
  element("trial-ack").click();
  expect(element<HTMLButtonElement>("trial-confirm").disabled).toBe(true);
  await activate("trial-cancel");
  await activate("trial-preview", review);
  expect(element<HTMLInputElement>("trial-ack").checked).toBe(false);
  element("trial-ack").click();
  await activate("trial-confirm", saved);
  expect(request()).toEqual({
    kind: "trialConfirm",
    command: { token: review.token, acknowledged: true },
  });
  expect(open).toHaveBeenCalledWith(saved);
});

it("keeps the original open when backup fails and invalidates the consent panel", async () => {
  await mount();
  reveal();
  await activate("trial-preview", review);
  element("trial-ack").click();
  invoke.mockRejectedValueOnce("backup_failed");
  element("trial-confirm").click();
  await settle();
  expect(open).not.toHaveBeenCalled();
  expect(element("status").textContent).toContain("Backup failed");
  expect(document.querySelector("dialog")).toBeNull();
  await activate("trial-preview");
  expect(document.querySelector("dialog")).toBeNull();
});

it("blocks read-only and dirty switches before contacting the host", async () => {
  await mount({ ...blank, writable: false });
  for (let n = 0; n < 7; n++) element("version").click();
  expect(element("trial-preview")).toBeNull();
  await mount(blank, true);
  reveal();
  element("trial-preview").click();
  await settle();
  expect(element("status").textContent).toContain("unsaved drafts");
  await mount(saved, true);
  element("trial-return").click();
  expect(element("status").textContent).toContain("unsaved drafts");
  expect(invoke).not.toHaveBeenCalled();
});

it("offers safe return even after a restart and asks whether to keep later edits", async () => {
  await mount(saved);
  expect(element("trial-preview")).toBeNull();
  element("trial-return").click();
  expect(element("trial-heading").textContent).toContain("Keep this trial");
  element("trial-cancel").click();
  expect(invoke).not.toHaveBeenCalled();
  await mount({ ...saved, revision: 2 });
  element("trial-return").click();
  expect(element("trial-heading").textContent).toContain("changes you saved");
  await activate("trial-keep", blank);
  expect(request()).toEqual({ kind: "trialReturn" });
  expect(open).toHaveBeenCalledWith(blank);
});

it("refuses a forced click without consent and stays put when a host switch is cancelled", async () => {
  await mount();
  reveal();
  await activate("trial-preview", review);
  element("trial-confirm").dispatchEvent(new MouseEvent("click"));
  expect(invoke).toHaveBeenCalledTimes(1);
  element("trial-ack").click();
  await activate("trial-confirm");
  expect(open).not.toHaveBeenCalled();
  await mount(saved);
  element("trial-return").click();
  await activate("trial-keep");
  expect(open).not.toHaveBeenCalled();
});
