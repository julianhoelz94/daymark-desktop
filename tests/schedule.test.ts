/** @file Exercise backup configuration independently of a native filesystem and editor drafts. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { schedule, type BackupPlan } from "../native-ui/schedule";
import { element } from "../native-ui/elements";

const invoke = vi.fn();
const profile: BackupPlan = {
  destinations: [
    {
      id: "local",
      location: "<strong>Work</strong>",
      next: 1_718_000_000_000,
      pending: null,
      failure: null,
      history: [],
      policy: { intervalHours: 24, daily: 14, weekly: 8, monthly: 12 },
    },
  ],
};
const version = {
  id: "one",
  manual: false,
  pinned: false,
  revision: 7,
  location: "Backups/local.daymark-backup",
  time: 1_717_000_000_000,
};
const complete = { destinations: [{ ...profile.destinations[0], history: [version] }] };
const pinned = {
  destinations: [{ ...profile.destinations[0], history: [{ ...version, pinned: true }] }],
};
const empty = { destinations: [] };

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML =
    '<main><button id="schedules-open">File → Backups</button><button id="preview"></button><div id="schedules"></div><div id="status"></div><input id="draft" value="unsaved"></main>';
  schedule({ drafts: { data: { writable: true } } } as Editor);
});
afterEach(() => vi.unstubAllGlobals());

/**
 * Activate a localized control through the real host transport.
 * @param caption - Visible button text.
 * @param result - Simulated host reply.
 * @returns Exact IPC fields sent by the UI.
 */
async function click(caption: string, result: BackupPlan | null = null) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (node) => node.textContent === caption,
  )!;
  invoke.mockResolvedValueOnce(result);
  button.click();
  await vi.waitFor(() => expect(document.querySelector("main")!.inert).toBe(false));
  return invoke.mock.lastCall?.[1].request;
}

it("enrolls and removes a folder without sending a displayed path or losing drafts", async () => {
  expect(await click("File → Backups", empty)).toEqual({
    kind: "schedule",
    command: { kind: "status" },
  });
  expect(element("schedules").textContent).toContain("No automatic backups");
  await click("Add destination");
  expect(element("schedules").textContent).toContain("No automatic backups");
  expect(await click("Add destination", profile)).toEqual({ kind: "addDestination" });
  expect(element("schedules").querySelector("strong")).toBeNull();
  expect(element("schedules").textContent).toContain("<strong>Work</strong>");
  expect(element("schedules").textContent).toContain("No verified backup yet");
  expect(await click("Back up now", complete)).toEqual({
    kind: "schedule",
    command: { kind: "manual", id: "local" },
  });
  expect(await click("Pin", pinned)).toMatchObject({
    command: { kind: "pin", id: "local", version: "one", pinned: true },
  });
  expect(await click("Unpin", complete)).toMatchObject({
    command: { kind: "pin", id: "local", version: "one", pinned: false },
  });
  expect(await click("Stop backups here", empty)).toMatchObject({
    command: { kind: "remove", id: "local" },
  });
  expect(element<HTMLInputElement>("draft").value).toBe("unsaved");
  await click("File → Backups");
  expect(element("schedules").hidden).toBe(true);
});

it("shows pending failures and updates interval and all retention fields", async () => {
  const pending = {
    destinations: [
      {
        ...profile.destinations[0],
        pending: 9,
        failure: "destination_unavailable",
        history: [{ ...version, manual: true }],
      },
    ],
  };
  await click("File → Backups", pending);
  const panel = element("schedules");
  expect(panel.textContent).toContain("Manual · kept");
  expect(panel.textContent).toContain("Revision 9 pending");
  expect(panel.textContent).toContain("At next open or within one minute while open");
  expect(panel.querySelector(".error")!.textContent).toContain("Reconnect the original drive");
  expect(await click("Retry pending backup", profile)).toMatchObject({
    command: { kind: "manual", id: "local" },
  });
  const fields = Array.from(panel.querySelectorAll("input"));
  expect(fields.map((node) => node.valueAsNumber)).toEqual([24, 14, 8, 12]);
  fields[0].value = "3";
  fields[1].value = "10";
  fields[2].value = "0";
  fields[3].value = "1";
  expect(await click("Apply settings", profile)).toEqual({
    kind: "schedule",
    command: {
      kind: "configure",
      id: "local",
      policy: { intervalHours: 3, daily: 10, weekly: 0, monthly: 1 },
    },
  });
  await click("Refresh status");
  const restore = vi.fn();
  element("preview").onclick = restore;
  await click("Restore from file…");
  expect(restore).toHaveBeenCalledOnce();
});
