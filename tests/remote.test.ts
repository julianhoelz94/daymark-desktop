/** @file Exercise the desktop backup commands with an isolated device-store response. */
// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { mount } from "../native-ui/remote";
import type { Report } from "../native-ui/remote-controls";

const empty: Report = {
  bytes: 4100,
  keys: false,
  driveAvailable: true,
  busy: [],
  errors: {},
  destinations: [],
};
const destination: Report["destinations"][number] = {
  provider: "dav",
  binding: "reviewed",
  folder: "<b>Folder</b>",
  account: "reader",
  policy: { daily: 14, weekly: 8, monthly: 12, intervalHours: 24 },
  history: [],
  qualified: false,
  pending: false,
  failure: null,
  candidates: [],
  automatic: false,
};
const manual = { name: "manual", time: 5, revision: 7, manual: true, pinned: false };
const active: Report = {
  ...empty,
  keys: true,
  destinations: [
    {
      ...destination,
      automatic: true,
      downloaded: true,
      qualified: true,
      history: [manual, { ...manual, name: "second", manual: false, pinned: true }],
      candidates: ["possible"],
    },
  ],
};
const invoke = vi.fn();

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML =
    '<main><div id="file-commands"></div><div id="status"></div><input id="draft" value="preserved"></main>';
  mount({ drafts: { data: { writable: false } } } as Editor);
  expect(document.getElementById("remote-open")).toBeNull();
  mount({ drafts: { data: { writable: true, schemaVersion: 5, revision: 7 } } } as Editor);
  expect(invoke).not.toHaveBeenCalled();
});
afterEach(() => {
  document.querySelector("dialog")?.dispatchEvent(new Event("close"));
  vi.unstubAllGlobals();
});

/** Locate an exact visible command in the dialog.
 * @param caption - Localized action.
 * @param index - Command occurrence.
 * @returns Associated button.
 */
function button(caption: string, index = 0): HTMLButtonElement {
  return Array.from(document.querySelectorAll("button")).filter((n) => n.textContent === caption)[
    index
  ]!;
}

/** Open the device panel with the specified redacted status.
 * @param result - Simulated native response.
 */
async function open(result: Report): Promise<void> {
  invoke.mockResolvedValueOnce(result);
  button("Remote backups").click();
  await vi.waitFor(() => expect(document.querySelector("[data-provider]")).toBeTruthy());
  expect(invoke.mock.calls[0]![1].request.command).toEqual({ kind: "status" });
}

/** Return the reviewed command sent to Rust before the subsequent status refresh.
 * @param caption - Button label.
 * @param result - Redacted response.
 * @param index - Optional repeated command.
 * @returns Request payload.
 */
async function activate(caption: string, result: Report, index = 0): Promise<object> {
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(result);
  button(caption, index).click();
  await vi.waitFor(() => expect(document.querySelector("main")!.inert).toBe(false));
  return invoke.mock.calls.at(-2)![1].request.command;
}

it("connects only on request, without receiving a password or opening local paths", async () => {
  await open(empty);
  expect(document.body.textContent).toContain("5 KiB");
  expect(document.body.textContent).toContain("create or load transfer keys");
  const [url, user] = document.querySelectorAll<HTMLInputElement>('[data-provider="dav"] input');
  url!.value = "https://example.invalid/My folder";
  user!.value = "owner";
  expect(await activate("Test and connect WebDAV", empty)).toEqual({
    kind: "webdav",
    endpoint: url!.value,
    username: "owner",
    consent: true,
    revision: 7,
  });
  expect(await activate("Connect Google Drive", { ...empty, busy: ["drive"] })).toEqual({
    kind: "authorize",
    folder: "Daymark",
    consent: true,
    revision: 7,
  });
  expect(
    await activate("Cancel transfer", {
      ...empty,
      driveAvailable: false,
      errors: { drive: "remote_cancelled" },
    }),
  ).toMatchObject({ kind: "cancel", provider: "drive" });
  expect(document.body.textContent).toContain("no Drive application registration");
  expect(document.body.textContent).toContain("Transfer stopped");
  expect(document.querySelector<HTMLInputElement>("#draft")!.value).toBe("preserved");
});

it("changes policy independently and verifies candidates before offline recovery", async () => {
  await open(active);
  expect(document.querySelector("strong b")).toBeNull();
  expect(document.body.textContent).toContain("Conditional writes verified");
  expect(document.body.textContent).toContain("Unverified · possible");
  expect(await activate("Back up now", active)).toEqual({
    kind: "backup",
    provider: "dav",
    binding: "reviewed",
    revision: 7,
  });
  const days = document.querySelector<HTMLInputElement>('input[type="number"]')!;
  days.value = "5";
  days.dispatchEvent(new Event("input"));
  expect(await activate("Apply settings", active)).toMatchObject({
    kind: "configure",
    policy: { daily: 5 },
    automatic: true,
  });
  expect(await activate("Unpin", active)).toMatchObject({
    kind: "pin",
    version: "second",
    pinned: false,
  });
  expect(await activate("Verify and download", active)).toMatchObject({
    kind: "download",
    version: "manual",
  });
  expect(await activate("Find other versions", active)).toMatchObject({ kind: "list" });
  expect(await activate("Verify and download", active, 2)).toMatchObject({
    kind: "download",
    version: "possible",
  });
  expect(await activate("Stop backups here", empty)).toMatchObject({ kind: "disconnect" });
});

it("distinguishes a paused retry, restricted DAV and an unverified drive folder", async () => {
  const drive = {
    ...destination,
    provider: "drive" as const,
    pending: true,
    failure: "drive_account",
    history: [{ ...manual, manual: false }],
    candidates: ["other"],
  };
  await open({ ...empty, destinations: [destination, drive] });
  expect(document.body.textContent).toContain("Backup only");
  expect(document.body.textContent).toContain("different account");
  expect(button("Retry pending backup")).toBeUndefined();
  await activate("Pin", { ...empty, keys: true, destinations: [drive] });
  expect(await activate("Retry pending backup", empty)).toMatchObject({
    kind: "backup",
    provider: "drive",
  });
});

it("polls until finished, preserving another destination's typed folder", async () => {
  await open({ ...empty, busy: ["drive"] });
  const url = document.querySelector<HTMLInputElement>('[data-provider="dav"] input')!;
  url.value = "https://example.invalid";
  invoke.mockResolvedValueOnce({ ...empty, busy: ["drive"] }).mockResolvedValueOnce(empty);
  await vi.waitFor(() => expect(button("Connect Google Drive")).toBeTruthy(), { timeout: 4000 });
  expect(document.querySelector('[data-provider="dav"] input')).toBe(url);
});

it("surfaces provider status failures without leaking diagnostics", async () => {
  await open({ ...empty, busy: ["dav"] });
  invoke.mockRejectedValueOnce("remote_space");
  await vi.waitFor(() =>
    expect(document.querySelector(".dialog-error")!.textContent).toContain("Storage is full"),
  );
});

it("handles an unavailable local status while invoked from the sync dialog", async () => {
  invoke.mockRejectedValueOnce("remote_missing");
  document.querySelector("main")!.inert = true;
  button("Remote backups").click();
  await vi.waitFor(() =>
    expect(document.querySelector(".dialog-error")!.textContent).toContain("No matching destination"),
  );
});
