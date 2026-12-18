/** @file Review explicit consent, local-only navigation, and WebDAV completion across repaints. */
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { connect, settled } from "../native-ui/connect";
import { openHosted, hostedAction } from "../native-ui/hosted";
import { openRemote } from "../native-ui/remote";
import type { Editor } from "../native-ui/editor";
import { transfer } from "../native-ui/bridge";
import { organizeFiles } from "../native-ui/file-menu";
vi.mock("../native-ui/bridge", () => ({ transfer: vi.fn() }));
vi.mock("../native-ui/hosted", () => ({ openHosted: vi.fn(), hostedAction: vi.fn() }));
vi.mock("../native-ui/remote", () => ({ openRemote: vi.fn() }));

const paint = vi.fn();
const request = vi.mocked(transfer);
let editor: Editor;
const html = '<main><span id="file-name" data-id="sample"></span><span id="status"></span></main>';

beforeEach(() => {
  vi.resetAllMocks();
  document.body.innerHTML = html;
  editor = { drafts: { dirty: false, data: { repositoryId: "sample" } }, paint } as unknown as Editor;
});

it("groups only available commands with their original handlers and labels", () => {
  document.body.innerHTML =
    '<div id="file-commands"><button id="backup">Backup</button><button id="sync-open">Sync</button><button id="health-open" hidden></button></div>';
  const backup = document.getElementById("backup")!;
  backup.onclick = paint;
  organizeFiles();
  const items = document.querySelectorAll("[role=group]");
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toBe("Sync and accountsSync");
  expect(items[1].querySelector("button")).toBe(backup);
  backup.click();
  expect(paint).toHaveBeenCalledOnce();
});

it("reviews a connection without sending data and reuses the exact fingerprint", async () => {
  request.mockResolvedValueOnce({
    repository: "sample",
    history: "one",
    destination: "<untrusted>",
    size: 456,
    review: "checked",
  });
  connect(editor, "webdav", "pair");
  await vi.waitFor(() => expect(document.querySelector("dialog")).toBeTruthy());
  expect(document.querySelector("dialog")!.textContent).toContain("<untrusted>");
  expect(request).toHaveBeenCalledOnce();
  document.querySelector<HTMLButtonElement>("dialog > button")!.click();
  await vi.waitFor(() => expect(paint).toHaveBeenCalledOnce());
  expect(request).toHaveBeenLastCalledWith("connect", { kind: "pair", review: "checked" });
  connect(editor, "webdav", "disconnect");
  await vi.waitFor(() => expect(paint).toHaveBeenCalledTimes(2));
  expect(request).toHaveBeenLastCalledWith("connect", { kind: "disconnect" });
});

it("keeps backup fallback and device settings independent of live consent", async () => {
  for (const problem of ["remote_missing", "remote_weak", "credential_unavailable", null]) {
    request.mockRejectedValueOnce(problem ? Error(problem) : null);
    connect(editor, "webdav", "pair");
    await vi.waitFor(() => expect(document.querySelector("main")!.dataset.saving).toBeUndefined());
  }
  expect(openRemote).toHaveBeenCalledTimes(2);
  connect(editor, "webdav", "settings");
  expect(openRemote).toHaveBeenCalledTimes(3);
  connect(editor, "hosted", "settings");
  connect(editor, "hosted", "sync");
  expect(openHosted).toHaveBeenCalledWith(editor);
  expect(hostedAction).toHaveBeenCalledWith(editor, "sync");
});

it("finishes a reviewed transfer across repaints without replacing a newer local draft", async () => {
  request.mockResolvedValueOnce({ done: false, job: "job1" }).mockResolvedValueOnce({ done: true });
  connect(editor, "webdav", "sync");
  connect(editor, "webdav", "sync");
  document.body.innerHTML = html;
  await vi.waitFor(() =>
    expect(document.getElementById("status")!.textContent).toContain("WebDAV checked"),
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith("connect", { kind: "poll", job: "job1" });
  expect(paint).not.toHaveBeenCalled();
});

it("defers background checks and suppresses messages outside their owning window", async () => {
  document.querySelector("main")!.dataset.saving = "true";
  settled(editor);
  expect(request).not.toHaveBeenCalled();
  delete document.querySelector("main")!.dataset.saving;
  request.mockRejectedValue(Error("sync_inactive"));
  settled(editor);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(document.getElementById("status")!.textContent).toBe("");
  connect(editor, "webdav", "sync");
  await vi.waitFor(() =>
    expect(document.getElementById("status")!.classList.contains("error")).toBe(true),
  );
  document.getElementById("file-name")!.remove();
  connect(editor, "webdav", "sync");
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(document.getElementById("status")!.classList.contains("error")).toBe(false);
  request.mockResolvedValueOnce({ done: true });
  settled(editor);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
});
