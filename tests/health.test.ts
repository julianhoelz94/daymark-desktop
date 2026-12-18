/** @file Exercise the exact review controls without real files or system dialogs. */
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { healthPicker, mount } from "../native-ui/health";
import { inPlace, batchRecovery } from "../native-ui/health-batch";
import { busy } from "../native-ui/elements";

const invoke = vi.fn();
const refresh = vi.fn();
const paint = vi.fn();
const scan = {
  token: "private",
  diagnostic: {
    schema: 4,
    verified: true,
    known: true,
    integrity: true,
    unique: true,
    links: true,
    foreign: true,
    resources: true,
  },
  history: {
    revision: 7,
    earliest: 3,
    gaps: [3, 2],
    more: false,
    points: [{ revision: 7, time: 1794021000000 }],
    snapshots: [],
    encrypted: false,
  },
};
const point = {
  token: "approved",
  revision: 4,
  current: 7,
  encrypted: false,
  differences: [{ table: "task_resource", changed: 0, added: 1, removed: 0 }],
};
const batch = { batch: "test", revision: 2, local: true, removed: false };
const review = {
  token: "token",
  name: "sample.daymark",
  repository: "repo",
  revision: 7,
  pending: 1,
  sync: false,
  remote: true,
};
const add = {
  ...review,
  plan: { seed: "fresh", anchor: "2031-02-13", counts: { meeting: 1, meeting_task: 2 } },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML =
    '<main id="picker"><section></section><div id="status"></div><div id="file-commands"></div></main>';
});

/** Build a minimal native workspace.
 * @param schemaVersion - Current or earlier format.
 * @param dirty - Whether drafts remain.
 * @returns Bound editor.
 */
function editor(schemaVersion = 4, dirty = false): Editor {
  const owner = {
    paint,
    drafts: { data: { schemaVersion, revision: 7, writable: true }, dirty, refresh },
  } as unknown as Editor;
  mount(owner);
  const parent = document.querySelector("section")!;
  inPlace(parent, owner, () => "2031-02-13");
  batchRecovery(parent, owner);
  return owner;
}

/** Activate a visible control and wait for queued work.
 * @param label - Button text or ID.
 */
async function click(label: string): Promise<void> {
  const item = Array.from(document.querySelectorAll("button")).find(
    (b) => b.id === label || b.textContent === label,
  )!;
  item.click();
  await vi.waitFor(() => expect(busy()).toBe(false));
}

/** Explicitly acknowledge a one-use proposal. */
async function confirm(): Promise<void> {
  const accept = document.querySelector<HTMLButtonElement>("#health-confirm")!;
  expect(accept.disabled).toBe(true);
  document.querySelector<HTMLInputElement>("#health-ack")!.click();
  expect(accept.disabled).toBe(false);
  await click("health-confirm");
}

/** Last structured request, which excludes native choices.
 * @returns Most recent command.
 */
function last() {
  return invoke.mock.calls.at(-1)![1].request.command;
}

it("does not bypass old formats or pending edits and flushes before preview", async () => {
  editor(3);
  expect(document.querySelector("button")).toBeNull();
  const owner = editor(4, true);
  await click("health-current");
  expect(invoke).not.toHaveBeenCalled();
  expect(document.querySelector("#status")!.textContent).toContain("Save your edits");
  const before = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  owner.saveBeforeNavigation = before;
  await click("health-current");
  before.mock.calls[0][0]();
  expect(before).toHaveBeenCalledTimes(2);
  expect(invoke).not.toHaveBeenCalled();
});

it("checks a closed file, displays only the redacted summary and allows cancellation", async () => {
  healthPicker();
  invoke
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      ...scan,
      history: null,
      diagnostic: { schema: 42, known: false, verified: false },
    })
    .mockResolvedValueOnce(true);
  await click("health-inspect");
  expect(document.querySelector("dialog")).toBeNull();
  await click("health-inspect");
  expect(last()).toEqual({ kind: "inspectFile" });
  expect(document.querySelector("dialog")!.textContent).toContain("Some checks failed");
  expect(JSON.parse(document.querySelector("pre")!.textContent!)).toEqual({
    schema: 42,
    known: false,
    verified: false,
  });
  await click("Save summary as JSON…");
  expect(last()).toEqual({ kind: "export", token: "private" });
  expect(document.querySelector("#status")!.textContent).toContain("saved");
});

it("disables points across gaps and saves only the exact reviewed version", async () => {
  editor();
  invoke.mockResolvedValueOnce(scan).mockResolvedValueOnce(point).mockResolvedValueOnce({ revision: 4 });
  await click("health-open");
  const input = document.querySelector<HTMLInputElement>("#health-revision")!;
  input.value = "2";
  input.dispatchEvent(new Event("input"));
  const submit = document.querySelector<HTMLButtonElement>("#health-compare")!;
  expect(submit.disabled).toBe(true);
  input.value = "4";
  input.dispatchEvent(new Event("input"));
  await click("health-compare");
  expect(last()).toEqual({ kind: "point", revision: 7, target: 4 });
  expect(document.querySelector("dialog")!.textContent).toContain("task resource");
  await confirm();
  expect(last()).toEqual({ kind: "recover", token: "approved", acknowledged: true });
  expect(document.querySelector("#status")!.textContent).toContain("revision 4");
});

it("shows a verified snapshot and clears a cancelled recovery ticket", async () => {
  editor();
  invoke
    .mockResolvedValueOnce({ ...scan, history: { ...scan.history, more: true } })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...point, differences: [], encrypted: true })
    .mockResolvedValueOnce(null);
  await click("health-open");
  await click("Compare a backup…");
  await click("Compare a backup…");
  expect(document.querySelector("dialog")!.textContent).toContain("encrypted");
  await confirm();
  expect(document.querySelector("#status")!.textContent).toEqual("");
});

it("checks delivery details and scope before materializing generated records", async () => {
  editor();
  invoke.mockResolvedValueOnce(add).mockResolvedValueOnce({ revision: 8 });
  await click("health-current");
  expect(last()).toEqual({ kind: "generate", anchor: "2031-02-13", revision: 7 });
  expect(document.querySelector("dialog")!.textContent).toContain("Remote backups on");
  expect(document.querySelector("dialog")!.textContent).toContain("meeting task 2");
  await confirm();
  expect(last()).toEqual({ kind: "apply", token: "token", acknowledged: true });
  expect(refresh).toHaveBeenCalledOnce();
  expect(paint).toHaveBeenCalledOnce();
});

it("preserves shared attachments and reviewed edits while removing untouched rows", async () => {
  editor();
  const plan = {
    removed: 2,
    kept: 13,
    details: [
      { remove: true, title: "Example", id: "a", count: 2 },
      { remove: false, title: "Shared", id: "b", count: 13 },
    ],
  };
  invoke
    .mockResolvedValueOnce([batch])
    .mockResolvedValueOnce({ ...review, sync: true, remote: false, plan })
    .mockResolvedValueOnce({ revision: 8 });
  await click("health-batches");
  await click("Review selective removal");
  expect(last()).toEqual({ kind: "remove", revision: 7, batch: "test" });
  expect(document.querySelector("dialog")!.textContent).toContain("Keep · Shared");
  await confirm();
  expect(paint).toHaveBeenCalledOnce();
});

it("provides an independent full review even after selected records were removed", async () => {
  editor();
  invoke
    .mockResolvedValueOnce([
      { ...batch, local: false },
      { ...batch, removed: true },
    ])
    .mockResolvedValueOnce(point);
  await click("health-batches");
  expect(document.querySelector("dialog")!.textContent).toContain("original backup");
  await click("Review full recovery");
  expect(last()).toEqual({ kind: "rollback", revision: 7, batch: "test" });
  invoke.mockRejectedValueOnce("preview_required");
  document.querySelector("dialog")!.dispatchEvent(new Event("close"));
  await vi.waitFor(() => expect(last()).toEqual({ kind: "cancel" }));
});

it("leaves no confirm action for an empty list or a fully retained batch", async () => {
  editor();
  invoke
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([batch])
    .mockResolvedValueOnce({ ...review, plan: { kept: 15, removed: 0, details: [] } });
  await click("health-batches");
  expect(document.querySelector("dialog")!.textContent).toContain("No local test batches");
  document.querySelector("dialog")!.remove();
  await click("health-batches");
  await click("Review selective removal");
  expect(document.querySelector("#health-confirm")).toBeNull();
});

it("keeps an uninterrupted range and cancels diagnostic export without claiming a save", async () => {
  editor();
  invoke
    .mockResolvedValueOnce({ ...scan, history: { ...scan.history, gaps: [] } })
    .mockResolvedValueOnce(null);
  await click("health-open");
  expect(document.querySelector("dialog")!.textContent).not.toContain("Incomplete");
  await click("Save summary as JSON…");
  expect(document.querySelector("#status")!.textContent).toBe("");
});

it("offers only catalog identities and hides plaintext import on protected owners", async () => {
  editor();
  const history = { ...scan.history, snapshots: [{ id: "opaque", revision: 4, time: 1794021000000 }] };
  invoke.mockResolvedValueOnce({ ...scan, history }).mockResolvedValueOnce(point);
  await click("health-open");
  const choice = document.querySelector<HTMLButtonElement>("dialog details:last-of-type button")!;
  await click(choice.textContent!);
  expect(last()).toEqual({ kind: "retained", revision: 7, id: "opaque" });
  document.querySelector("dialog")!.remove();
  invoke.mockResolvedValueOnce({ ...scan, history: { ...scan.history, encrypted: true } });
  await click("health-open");
  expect(document.querySelector("dialog")!.textContent).not.toContain("Compare a backup…");
});
