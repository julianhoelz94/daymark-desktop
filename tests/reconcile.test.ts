/** @file Sync indicator, account commands, conflict comparison and stale review safeguards. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { busy } from "../native-ui/elements";
import * as bridge from "../native-ui/bridge";
import { delivery, mount, type SyncState } from "../native-ui/reconcile";
import { connect } from "../native-ui/connect";
vi.mock("../native-ui/connect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../native-ui/connect")>()),
  connect: vi.fn(),
}));
const invoke = vi.fn();
const refresh = vi.fn();
const paint = vi.fn();
const openRecord = vi.fn();
const local = { table: "meeting", fields: { id: "meeting", note: "<strong>North</strong>" } };
const remote = { table: "meeting", fields: { id: "meeting", note: "Harbour" } };
const conflict = {
  id: "change",
  target: "meeting",
  device: "peer",
  revision: 4,
  text: true,
  action: "agenda.note",
  base: [{ table: "meeting", fields: { note: "Sea" } }],
  local: [local],
  remote: [remote],
};
const state: SyncState = {
  repositoryId: "repo",
  historyId: "branch",
  revision: 6,
  provider: null,
  confirmed: null,
  error: null,
  upload: 0,
  download: 0,
  conflicts: [],
  devices: [],
  received: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML =
    '<main><span id="mode"></span><div id="status"></div><div id="file-commands"></div></main>';
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Prepare just the saved identities used by a sync center.
 * @param view - Status read from the owner.
 * @param options - Simulated editor state.
 * @returns Editor owning the candidate.
 */
function editor(
  view: SyncState,
  options: { version?: number; dirty?: boolean; writable?: boolean } = {},
): Editor {
  const owner = {
    paint,
    openRecord,
    drafts: {
      dirty: options.dirty,
      refresh,
      data: {
        schemaVersion: options.version ?? 4,
        writable: options.writable ?? true,
        repositoryId: "repo",
        revision: 6,
        tasks: [{ id: "task", title: "Cover" }],
        occurrences: [{ id: "instance", taskId: "task" }],
        meetings: [{ id: "meeting", title: "Review" }],
        points: [{ id: "question", meetingId: "meeting" }],
        replies: [{ id: "answer", pointId: "question" }],
      },
    },
  } as unknown as Editor;
  invoke.mockResolvedValue(view);
  mount(owner);
  return owner;
}

/**
 * Wait for the serialized host command queue after a click.
 * @param name - ID or visible button text.
 */
async function click(name: string): Promise<void> {
  const item = [...document.querySelectorAll("button")].find(
    (node) => node.id === name || node.textContent === name,
  )!;
  item.click();
  await vi.waitFor(() => expect(busy()).toBe(false));
}

it("does not claim delivery before confirmation or when any work remains", () => {
  expect(delivery(state)).toBe("syncLocal");
  const connected: SyncState = { ...state, provider: "webdav", download: null };
  expect(delivery(connected)).toBe("syncPending");
  const ready = { ...connected, confirmed: 1234 };
  expect(delivery(ready)).toBe("syncConfirmed");
  expect(delivery({ ...ready, upload: 1 })).toBe("syncPending");
  expect(delivery({ ...ready, download: 2 })).toBe("syncPending");
  expect(delivery({ ...ready, error: "offline" })).toBe("syncCheck");
  expect(delivery({ ...ready, conflicts: [conflict] })).toBe("syncReview");
  editor(state, { version: 3 });
  editor(state, { writable: false });
  expect(document.querySelector("button")).toBeNull();
});

it("drops detached and out-of-order status reads and checks an enabled method frequently", async () => {
  vi.useFakeTimers();
  const enabled: SyncState = { ...state, provider: "hosted", confirmed: 555, download: null };
  editor({ ...enabled, revision: 5 });
  await vi.advanceTimersByTimeAsync(1);
  const badge = document.querySelector("#sync-state")!;
  expect(badge.textContent).toBe("Sync pending");
  invoke.mockResolvedValueOnce(enabled);
  await vi.advanceTimersByTimeAsync(4000);
  expect(badge.textContent).toBe("Synced");
  badge.remove();
  await vi.advanceTimersByTimeAsync(4000);
  expect(invoke).toHaveBeenCalledTimes(2);
  editor({ ...enabled, repositoryId: "different" });
  await vi.advanceTimersByTimeAsync(1);
  expect(document.querySelector("#sync-state")!.textContent).toBe("Sync center");
});

it("reports an unavailable local status, recovers from the menu, and offers opt-in pairing", async () => {
  invoke.mockRejectedValueOnce("sync_unavailable");
  const owner = editor(state);
  await vi.waitFor(() => expect(document.querySelector("#sync-state")!.textContent).toBe("Unavailable"));
  await click("sync-open");
  expect(document.querySelector("#sync-center")!.textContent).toContain("No changes received yet");
  await click("WebDAV");
  expect(connect).toHaveBeenCalledWith(owner, "webdav", "pair");
});

it.each([
  ["Sync now", "sync"],
  ["Reconnect", "pair"],
  ["Connection settings", "settings"],
  ["Disconnect", "disconnect"],
])("routes %s only to the active method", async (label, action) => {
  const owner = editor({
    ...state,
    provider: "hosted",
    download: null,
    error: "sync_missing_base",
    devices: ["device"],
    confirmed: 1234,
  });
  await click("sync-state");
  expect(document.querySelector("#sync-center")!.textContent).toContain("Unavailable");
  await click(label);
  expect(connect).toHaveBeenCalledWith(owner, "hosted", action);
});

it("renders plain text, precise German dates, empty rows and navigation to a live record", async () => {
  const alternatives: SyncState["conflicts"][number] = {
    ...conflict,
    target: "unknown",
    text: false,
    local: [
      { table: "occurrence", fields: { due_day: "2028-01-31", days: ["2028-02-01"] } },
      { table: "task", fields: null },
    ],
    remote: [
      { table: "occurrence", fields: { due_day: null, days: [] } },
      { table: "task", fields: { title: "Cover" } },
    ],
    base: [{ table: "occurrence", fields: null }],
  };
  editor({
    ...state,
    conflicts: [conflict, alternatives],
    received: ["answer", "instance", "removed"].map((target) => ({
      target,
      id: target,
      action: "week.deadline",
    })),
  });
  await click("sync-open");
  const panel = document.querySelector("#sync-center")!;
  expect(panel.textContent).toContain("<strong>North</strong>");
  expect(panel.textContent).toContain("31.01.2028");
  expect(panel.textContent).toContain("01.02.2028");
  expect(panel.querySelectorAll(".sync-received")).toHaveLength(2);
  await click("Review later");
  expect(panel.textContent).toContain("Deferred");
  expect(invoke).toHaveBeenCalledTimes(2);
  await click("Review · week · deadline");
  expect(openRecord).toHaveBeenCalledWith("meeting", "meeting");
});

it.each([
  ["Keep local", "local"],
  ["Accept incoming", "remote"],
  ["Keep both drafts", "both"],
])("commits %s against only the reviewed revision", async (label, choice) => {
  editor({ ...state, conflicts: [conflict] });
  await click("sync-open");
  await click(label);
  expect(invoke.mock.calls.at(-1)![1].request.command).toEqual({
    kind: "resolve",
    expectedRevision: 6,
    id: "change",
    choice,
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(paint).toHaveBeenCalledWith("sync-state");
});

it("reopens after concurrent edits without resubmitting and retains failed decisions", async () => {
  editor({ ...state, conflicts: [conflict] });
  await click("sync-open");
  invoke.mockRejectedValueOnce("stale_revision");
  await click("Keep local");
  expect(document.querySelector(".dialog-error")!.textContent).toContain("This file changed");
  await click("Review latest changes");
  invoke.mockRejectedValueOnce("sync_identity");
  await click("Accept incoming");
  expect(document.querySelector(".dialog-error")!.textContent).toContain("repository");
  expect(refresh).not.toHaveBeenCalled();
});

it("guards unsent writing before connecting or applying a choice", async () => {
  editor({ ...state, conflicts: [conflict] }, { dirty: true });
  await click("sync-open");
  await click("Keep local");
  await click("Hosted sync");
  expect(document.querySelector("#status")!.textContent).toContain("pending edits");
  expect(connect).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("will not display another file’s response", async () => {
  editor({ ...state, repositoryId: "changed" });
  await click("sync-open");
  expect(document.querySelector("#sync-center")).toBeNull();
});

it("batches only settled WebDAV changes, leaving idle, failed and deferred states offline", async () => {
  vi.useFakeTimers();
  const enabled: SyncState = { ...state, provider: "webdav", confirmed: 555, upload: 1 };
  editor(enabled);
  const sync = vi.fn();
  invoke.mockImplementation(async (_name, { request }) => {
    if (request.kind === "connect") {
      sync(request.command);
      return { done: true };
    }
    return enabled;
  });
  await vi.advanceTimersByTimeAsync(3999);
  expect(sync).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2);
  expect(sync).toHaveBeenCalledWith({ kind: "sync" });
  for (const view of [
    { ...enabled, error: "offline" },
    { ...enabled, conflicts: [conflict] },
    { ...enabled, upload: 0 },
  ]) {
    invoke.mockResolvedValueOnce(view);
    await vi.advanceTimersByTimeAsync(4000);
  }
  expect(sync).toHaveBeenCalledTimes(1);
  invoke.mockResolvedValueOnce({ ...enabled, upload: 0, confirmed: null });
  await vi.advanceTimersByTimeAsync(4000);
  expect(sync).toHaveBeenCalledTimes(2);
});

it("refreshes a disconnected window after a connection is enabled elsewhere", async () => {
  editor(state);
  await vi.waitFor(() =>
    expect(document.querySelector("#sync-state")!.textContent).toBe("Saved locally"),
  );
  invoke.mockResolvedValueOnce({ ...state, provider: "webdav", confirmed: 456 });
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(document.querySelector("#sync-state")!.textContent).toBe("Synced"));
});

it("detects pairing in another window without focus or a remote request from an idle check", async () => {
  vi.useFakeTimers();
  editor(state);
  await vi.advanceTimersByTimeAsync(1);
  const badge = document.querySelector("#sync-state")!;
  expect(badge.textContent).toBe("Saved locally");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(invoke).toHaveBeenCalledTimes(2);
  invoke.mockResolvedValueOnce({ ...state, provider: "webdav", upload: 1 });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(badge.textContent).toBe("Sync pending");
  await vi.advanceTimersByTimeAsync(4000);
  expect(badge.textContent).toBe("Saved locally");
  expect(invoke).toHaveBeenCalledTimes(4);
  for (const [, { request }] of invoke.mock.calls)
    expect(request).toEqual({ kind: "reconcile", command: { kind: "status" } });
});

it.each(["success", "failure"])(
  "ignores a delayed status %s after pairing at the same revision",
  async (outcome) => {
    vi.useFakeTimers();
    let finish!: () => void;
    const pending = new Promise<SyncState>((resolve, reject) => {
      finish = () => (outcome === "success" ? resolve(state) : reject("unavailable"));
    });
    // Hold the first reply outside the serialized host queue to simulate reordered callbacks.
    const first = vi.spyOn(bridge, "transfer").mockReturnValueOnce(pending);
    editor({ ...state, provider: "hosted", upload: 1 });
    first.mockRestore();
    await vi.advanceTimersByTimeAsync(1);
    window.dispatchEvent(new Event("daymark-sync-changed"));
    await vi.advanceTimersByTimeAsync(1);
    const badge = document.querySelector("#sync-state")!;
    expect(badge.textContent).toBe("Sync pending");
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(badge.textContent).toBe("Sync pending");
    await vi.advanceTimersByTimeAsync(4000);
    expect(invoke).toHaveBeenCalledTimes(2);
  },
);
