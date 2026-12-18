/** @file Exercise the hosted setup dialog and local-only scheduling guards. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { hostedAction, mount, openHosted } from "../native-ui/hosted";
import { execute, synchronize, watch, type Identity } from "../native-ui/hosted-transfer";
import type { Editor } from "../native-ui/editor";
import { mount as mountStatus } from "../native-ui/reconcile";
import { mountPicker } from "../native-ui/picker";

const invoke = vi.fn();
const refresh = vi.fn();
const paint = vi.fn();
let local: Identity;
let editor: Editor;
const site = "https://sync.example";

/** Resolve a control in the current dialog.
 * @param selector - Stable fixture selector.
 * @returns Active field.
 */
function field(selector: string): HTMLInputElement {
  return document.querySelector(selector)!;
}

/** Find a named keyboard command.
 * @param name - Localized test caption.
 * @returns Active command.
 */
function button(name: string): HTMLButtonElement {
  return Array.from(document.querySelectorAll("button")).find((item) => item.textContent === name)!;
}

/** Execute pending DOM callbacks. */
async function settle() {
  await vi.advanceTimersByTimeAsync(1);
}

/** Read the most recent public request for one operation.
 * @param kind - Operation to find.
 * @returns Original redacted fields.
 */
function sent(kind: string) {
  return invoke.mock.calls.map((call) => call[1].request.command).findLast((c) => c.kind === kind);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  document.body.innerHTML = '<main><div id="status"></div><div id="file-commands"></div></main>';
  local = { repository: "paper", device: "one", origin: null, ready: true, active: false };
  editor = {
    drafts: {
      data: {
        repositoryId: "paper",
        schemaVersion: 4,
        hasKeys: true,
        protected: false,
        writable: true,
        tabsEnabled: true,
        revision: 7,
      },
      refresh,
      dirty: false,
    },
    paint,
  } as unknown as Editor;
  invoke.mockImplementation((_: string, { request }) => {
    const action = request.command;
    if (!action) return null;
    if (request.kind === "reconcile") {
      return {
        repositoryId: "paper",
        revision: 7,
        provider: local.active ? "hosted" : null,
        confirmed: null,
        upload: local.active ? 1 : 0,
        conflicts: [],
      };
    }
    if (action.kind === "status") return { ...local };
    if (action.kind === "signIn") local.origin = site;
    if (action.kind === "pair") local.active = true;
    if (action.kind === "disconnect") local.active = false;
    if (action.kind === "devices") {
      return {
        devices: ["active", "pending", "revoked", "active"].map((state, index) => ({
          state,
          device: ["one", "two", "old", "three"][index],
          seen: "2026-03-01T10:00:00Z",
        })),
      };
    }
    return {};
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "resumes local checks after a long backup preview and rechecks hosted consent (active %s)",
  async (active) => {
    const page = new DOMParser().parseFromString(
      readFileSync("native-ui/index.html", "utf8"),
      "text/html",
    );
    document.body.replaceChildren(
      ...Array.from(page.body.children, (node) => document.importNode(node, true)),
    );
    const snapshot = {
      repositoryId: "paper",
      fileName: "Paper.daymark",
      revision: 7,
      schemaVersion: 4,
      topics: [],
      topicIds: [],
      meetings: [],
      points: [],
      replies: [],
      tasks: [],
      occurrences: [],
      links: [],
    };
    Object.assign(local, { origin: site, active: true });
    invoke.mockResolvedValueOnce({
      ...snapshot,
      writable: true,
      protected: false,
      tabsEnabled: true,
      hasKeys: true,
      workflows: {},
    });
    mountPicker();
    await settle();
    const badge = field("#sync-state");
    expect(badge.textContent).toBe("Sync pending");
    invoke.mockResolvedValueOnce({ snapshot, counts: {}, location: "test", time: null });
    field("#preview").click();
    await settle();
    expect(badge.isConnected).toBe(false);
    invoke.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(invoke).not.toHaveBeenCalled();
    local.active = active;
    field("#cancel-preview").click();
    await settle();
    expect(field("#sync-state")).toBe(badge);
    expect(badge.textContent).toBe(active ? "Sync pending" : "Saved locally");
    /** Inspect service requests without depending on the order of local tab checks.
     * @returns Observed pairs of operation and command names.
     */
    const operations = () =>
      invoke.mock.calls.map(([, { request }]) => [request.kind, request.command?.kind]);
    expect(operations()).toContainEqual(["reconcile", "status"]);
    expect(operations()).toContainEqual(["hosted", "status"]);
    expect(operations()).not.toContainEqual(["hosted", "sync"]);
    invoke.mockClear();
    await vi.advanceTimersByTimeAsync(4000);
    expect(operations().some(([kind]) => kind === "reconcile")).toBe(active);
    expect(operations().some(([, kind]) => kind === "sync")).toBe(active);
    field("#close").click();
    await settle();
  },
);

it("requires explicit consent and compares device identities before activating service", async () => {
  mount(editor);
  await settle();
  expect(invoke).toHaveBeenCalledOnce();
  field("#hosted-open").click();
  await settle();
  expect(field("#hosted-dialog").textContent).toContain("Repository paper");
  expect(field("#hosted-dialog").textContent).toContain("This device one");
  expect(field("#hosted-sign-in").disabled).toBe(true);
  field("#hosted-site").value = site;
  field("#hosted-consent").click();
  field("#hosted-sign-in").click();
  await settle();
  expect(sent("signIn")).toEqual({ kind: "signIn", origin: site, expectedRevision: 7, consent: true });
  expect(sent("pair")).toBeUndefined();
  invoke.mockResolvedValueOnce({ pending: true });
  field("#hosted-pair").click();
  await settle();
  expect(field("dialog").textContent).toContain("first computer");
  field("#hosted-pair").click();
  await settle();
  expect(sent("pair")).toEqual({
    kind: "pair",
    repository: "paper",
    device: "one",
    expectedRevision: 7,
  });
  button("Review devices").click();
  await settle();
  expect(document.querySelectorAll(".hosted-device")).toHaveLength(4);
  expect(document.querySelectorAll(".hosted-device details")).toHaveLength(3);
  button("Confirm for two").click();
  await settle();
  expect(sent("approve").target).toBe("two");
  button("Review devices").click();
  await settle();
  button("Confirm for three").click();
  await settle();
  expect(sent("revoke").target).toBe("three");
  button("Sign out and pause").click();
  await settle();
  expect(field("#status").textContent).toContain("Signed out");
});

it("does not activate for previews, missing keys or an inactive authorization", async () => {
  editor.drafts.data.writable = false;
  mount(editor);
  expect(document.querySelector("#hosted-open")).toBeNull();
  editor.drafts.data.writable = true;
  editor.drafts.data.hasKeys = false;
  local.ready = false;
  mount(editor);
  expect(invoke).not.toHaveBeenCalled();
  hostedAction(editor, "pair");
  await settle();
  expect(field("dialog").textContent).toContain("protection settings");
  expect(document.querySelector("#hosted-site")).toBeNull();
  field("dialog").remove();
  hostedAction(editor, "disconnect");
  await settle();
  expect(paint).toHaveBeenCalledOnce();
});

it("cancels a dismissed browser flow and handles detached workers safely", async () => {
  const panel = document.createElement("section");
  invoke.mockResolvedValueOnce({ busy: true, job: "one" });
  const result = expect(execute({ kind: "signIn" }, panel)).rejects.toThrow("hosted_cancelled");
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(sent("cancel").job).toBe("one");
  invoke
    .mockResolvedValueOnce({ busy: true, job: "two" })
    .mockResolvedValueOnce({ received: 2, more: true });
  const transfer = synchronize(editor, true);
  await synchronize(editor, true);
  await vi.advanceTimersByTimeAsync(100);
  await transfer;
  expect(sent("poll").job).toBe("two");
  expect(refresh).toHaveBeenCalledOnce();
  expect(paint).toHaveBeenCalledOnce();
  expect(field("#status").textContent).toContain("Open Sync center to review pending changes");
});

it("defers automatic updates during edits and retries a network outage without surfacing raw details", async () => {
  const root = field("main");
  watch(editor, root, local);
  await vi.advanceTimersByTimeAsync(1200);
  expect(invoke).not.toHaveBeenCalled();
  Object.assign(local, { origin: site, active: true });
  watch(editor, root, local);
  Object.assign(editor.drafts, { dirty: true });
  await vi.advanceTimersByTimeAsync(1200);
  await synchronize(editor, true);
  await synchronize(editor, false);
  expect(field("#status").textContent).toContain("pending edits");
  expect(invoke).not.toHaveBeenCalled();
  Object.assign(editor.drafts, { dirty: false });
  invoke.mockRejectedValueOnce("hosted_offline");
  await vi.advanceTimersByTimeAsync(1200);
  expect(invoke).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10000);
  expect(invoke).toHaveBeenCalledTimes(2);
  invoke.mockRejectedValueOnce("hosted_denied");
  await vi.advanceTimersByTimeAsync(2600);
  expect(invoke).toHaveBeenCalledTimes(3);
  watch(editor, root, local);
  root.remove();
  await vi.advanceTimersByTimeAsync(1200);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("uses the same manual sync path from the settings and sync center", async () => {
  Object.assign(local, { origin: site, active: true });
  mount(editor);
  await settle();
  openHosted(editor);
  await settle();
  button("Sync now").click();
  await settle();
  expect(document.querySelector("dialog")).toBeNull();
  expect(sent("sync")).toBeDefined();
  invoke.mockRejectedValueOnce("hosted_denied");
  hostedAction(editor, "sync");
  await settle();
  expect(field("#status").textContent).toContain("permission");
  invoke.mockRejectedValueOnce("hosted_offline");
  hostedAction(editor, "disconnect");
  await settle();
  expect(field("#status").textContent).toContain("unreachable");
});

it("retains settings on errors without displaying raw host details", async () => {
  invoke.mockRejectedValueOnce("hosted_login");
  openHosted(editor);
  await settle();
  expect(field("#status").textContent).toContain("Sign in again");
  field("dialog").remove();
  mount(editor);
  await settle();
  field("#hosted-open").click();
  await settle();
  field("#hosted-consent").click();
  invoke.mockRejectedValueOnce("private:/sensitive");
  field("#hosted-sign-in").click();
  await settle();
  expect(field("dialog").textContent).not.toContain("private");
  expect(field("#hosted-site")).not.toBeNull();
});

it("does not apply the next page to a replacement repository", async () => {
  invoke
    .mockResolvedValueOnce({ busy: true, job: "job" })
    .mockResolvedValueOnce({ received: 1, more: true });
  const work = synchronize(editor, true);
  field("main").remove();
  await vi.advanceTimersByTimeAsync(100);
  await work;
  expect(refresh).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("cancels the exact listener after browser handoff fails and preserves the original error", async () => {
  invoke
    .mockResolvedValueOnce({ busy: true, job: "browser" })
    .mockRejectedValueOnce("link_unavailable")
    .mockRejectedValueOnce("hosted_cancelled");
  const work = expect(execute({ kind: "signIn" })).rejects.toThrow("link_unavailable");
  await vi.advanceTimersByTimeAsync(100);
  await work;
  expect(sent("cancel")).toEqual({ kind: "cancel", job: "browser" });
});

it("updates the same window immediately on pairing and sign-out without claiming a pending edit synced", async () => {
  field("main").insertAdjacentHTML("afterbegin", '<span id="mode"></span>');
  local.origin = site;
  mount(editor);
  mountStatus(editor);
  await settle();
  const badge = field("#sync-state");
  expect(badge.textContent).toBe("Saved locally");
  field("#hosted-open").click();
  await settle();
  field("#hosted-pair").click();
  await settle();
  expect(badge.textContent).toBe("Sync pending");
  expect(sent("sync")).toBeUndefined();
  button("Sync now").click();
  await settle();
  expect(field("#status").textContent).toContain("pending changes");
  expect(badge.textContent).toBe("Sync pending");
  field("#hosted-open").click();
  await settle();
  button("Sign out and pause").click();
  await settle();
  expect(badge.textContent).toBe("Saved locally");
  expect(invoke.mock.calls.filter(([, args]) => args.request.command.kind === "sync")).toHaveLength(1);
});
