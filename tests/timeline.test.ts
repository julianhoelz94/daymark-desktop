/** @file Exercise the exact comparison, commitment and shortcut paths without a native renderer. */
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { mount, undo, type HistoryEvent, type Timeline } from "../native-ui/timeline";
import { busy } from "../native-ui/elements";

const invoke = vi.fn();
const commit = vi.fn();
const refresh = vi.fn();
const paint = vi.fn();
const event: HistoryEvent = {
  revision: 3,
  action: "agenda.reply",
  time: 1761000000000,
  change: "change",
  target: "answer",
  device: "one",
  undone: false,
};
const before = { text: "<strong>Original</strong>" };
const after = { text: "Correction" };
const edit = { entity: "reply", fields: ["text"], before, after, current: { text: "Newer" } };
const comparison = { reviewedAt: 7, changes: [edit], canUndo: false, canRestore: true };
const empty: Timeline = { days: 30, bin: [], completed: {}, events: [] };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.innerHTML =
    '<main><div id="status"></div><div id="feature-tools"></div><div id="meeting-commands"></div><input id="editing"></main>';
});

/**
 * Mount a single synthetic workspace and mocked storage methods.
 * @param state - Optional saved history.
 * @param dirty - Whether the editor is holding pending text.
 * @param writable - File permission.
 * @param view - Active tab.
 * @returns Mounted document controller.
 */
function editor(state?: Timeline, dirty = false, writable = true, view = "meeting"): Editor {
  const owner = {
    view,
    selected: "m",
    paint,
    drafts: { data: { workflows: { timeline: state }, revision: 7, writable }, dirty, commit, refresh },
  } as unknown as Editor;
  mount(owner);
  return owner;
}

/**
 * Select the latest matching control in nested review dialogs.
 * @param name - Caption or element ID.
 */
async function click(name: string) {
  const node = Array.from(document.querySelectorAll("button"))
    .filter((n) => n.id === name || n.textContent === name || n.getAttribute("aria-label") === name)
    .at(-1)!;
  node.click();
  await vi.waitFor(() => expect(busy()).toBe(false));
}

/**
 * Dispatch the application shortcut from a particular focus context.
 * @param selector - Focus target.
 * @param options - Modifier state.
 * @returns Whether the browser owns the keystroke.
 */
function key(selector: string, options: KeyboardEventInit) {
  return document
    .querySelector(selector)!
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true, ...options }),
    );
}

it("leaves old schemas, previews and editor-local keystrokes alone", async () => {
  editor();
  editor(empty, false, false);
  expect(document.querySelector("#timeline-open")).toBeNull();
  editor(
    {
      ...empty,
      events: [
        { ...event, device: "other" },
        { ...event, undone: true },
        { ...event, action: "timeline.undo" },
        { ...event, revision: 5, action: "fixture.add" },
        { ...event, revision: 6, action: "fixture.remove" },
        event,
      ],
      device: "one",
    },
    false,
    true,
    "week",
  );
  expect(key("#editing", { ctrlKey: true })).toBe(true);
  for (const options of [
    { altKey: true },
    { isComposing: true },
    { shiftKey: true },
    { ctrlKey: true, key: "x" },
    {},
  ]) {
    expect(key("#timeline-open", options)).toBe(true);
  }
  expect(key("#timeline-open", { metaKey: true })).toBe(false);
  await vi.waitFor(() => expect(paint).toHaveBeenCalledOnce());
  expect(commit).toHaveBeenCalledExactlyOnceWith({
    kind: "workflow",
    feature: "timeline",
    edit: { kind: "undo", revision: 3 },
  });
});

it("keeps local drafts safe and lets the user cancel deletion", async () => {
  const busyEditor = editor(empty, true);
  await click("Delete meeting");
  undo(busyEditor, 3);
  expect(document.querySelector("#status")!.textContent).toContain("pending edits");
  expect(document.querySelector("dialog")).toBeNull();
  expect(commit).not.toHaveBeenCalled();
});

it("exposes completion, empty history, retention and deliberate meeting deletion", async () => {
  editor(empty);
  await click("Complete meeting");
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({ edit: { kind: "complete", meetingId: "m" } }),
  );
  await click("Delete meeting");
  expect(document.querySelector("dialog")!.textContent).toContain("30 days");
  await click("Move to recycle bin");
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({ edit: { kind: "deleteMeeting", meetingId: "m" } }),
  );
  await click("timeline-open");
  expect(document.querySelector("main")!.textContent).toContain("No changes yet");
  await click("Recycle bin");
  expect(document.querySelector("main")!.textContent).toContain("recycle bin is empty");
  document.querySelector<HTMLInputElement>("dialog input")!.value = "11";
  await click("Apply period");
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({ edit: { kind: "retention", days: 11 } }),
  );
});

it("compares committed versions in one completed meeting without treating user text as HTML", async () => {
  editor({ ...empty, completed: { m: event.time } });
  expect(document.querySelector("#timeline-completed")!.textContent).toContain("Completed");
  invoke.mockResolvedValueOnce({ events: [event] }).mockResolvedValueOnce(comparison);
  await click("Meeting history");
  expect(invoke.mock.lastCall?.[1].request.command.query).toEqual({ kind: "events", meetingId: "m" });
  await click("Revision 3 · agenda · reply");
  expect(Array.from(document.querySelectorAll("dd"), (n) => n.textContent)).toEqual([
    before.text,
    after.text,
    "Newer",
  ]);
  expect(document.querySelector("strong")).toBeNull();
  await click("Restore earlier wording");
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({ edit: { kind: "restore", revision: 3, after: false, reviewedAt: 7 } }),
  );
  await click("Restore this version");
  expect(commit).toHaveBeenLastCalledWith(
    expect.objectContaining({ edit: { kind: "restore", revision: 3, after: true, reviewedAt: 7 } }),
  );
});

it("rechecks a stale comparison before offering a fresh review", async () => {
  editor({ ...empty, events: [event] });
  invoke.mockResolvedValueOnce(comparison);
  commit.mockRejectedValueOnce(new Error("stale_revision"));
  await click("timeline-open");
  await click("Revision 3 · agenda · reply");
  await click("Restore this version");
  expect(document.querySelector("main")!.textContent).toContain("Newer changes");
  await click("Review latest changes");
  expect(refresh).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledOnce();
});

it("reports a missing relationship and never retries a group silently", async () => {
  const owner = editor({ ...empty, events: [event] });
  commit.mockRejectedValueOnce(new Error("timeline_conflict"));
  undo(owner, 3);
  await vi.waitFor(() =>
    expect(document.querySelector(".dialog-error")!.textContent).toContain("missing item"),
  );
  invoke.mockRejectedValueOnce("storage_error");
  await click("Meeting history");
  expect(commit).toHaveBeenCalledOnce();
});

it("shows removal dates and restores a deletion by its exact revision", async () => {
  const item = {
    kind: "meeting",
    id: "m",
    name: "Review",
    revision: 3,
    deleted: event.time,
    expires: event.time + 86400000,
  };
  editor({ ...empty, bin: [item] });
  invoke.mockResolvedValueOnce({
    ...comparison,
    canRestore: false,
    canUndo: true,
    changes: [{ ...edit, before: null, after: { text: "" }, current: { text: null } }],
  });
  await click("timeline-open");
  await click("Recycle bin");
  expect(document.querySelector("main")!.textContent).toContain("Permanent removal");
  await click(item.name);
  expect(document.querySelector("main")!.textContent).toContain("Not present");
  await click("Restore deletion · Revision 3");
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({ edit: { kind: "undo", revision: 3 } }));
});

it("requests older history using a stable cursor and rejects unavailable versions", async () => {
  const entries = Array.from({ length: 20 }, (_, index) => ({
    ...event,
    revision: 23 - index,
    undone: true,
  }));
  editor({ ...empty, events: entries });
  invoke
    .mockResolvedValueOnce({ events: [event] })
    .mockResolvedValueOnce({ ...comparison, canRestore: false })
    .mockRejectedValueOnce("timeline_conflict")
    .mockResolvedValueOnce({ ...comparison, canRestore: false, canUndo: true });
  await click("timeline-open");
  await click("Older changes");
  expect(invoke.mock.lastCall?.[1].request.command.query.before).toBe(4);
  await click("Revision 3 · agenda · reply");
  expect(document.querySelector("main")!.textContent).toContain("newer edits");
  await click("Revision 4 · agenda · reply");
  expect(document.querySelector("main")!.textContent).toContain("missing item");
  await click("Revision 5 · agenda · reply");
  await click("Undo this change");
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({ edit: { kind: "undo", revision: 5 } }));
});
