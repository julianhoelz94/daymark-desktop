/** @file Library, schedule and selective carryover through the real keyboard editor. */
// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { mount } from "../native-ui/sessionbook";
import type { Book } from "../native-ui/sessionbook-common";

const invoke = vi.fn();
const source = readFileSync("native-ui/index.html", "utf8");
const id = randomUUID();
const title = "Maße 海 <em>" + id;
const entry = {
  id: "tpl",
  title,
  category: "Folio",
  version: 1,
  guidance: "Ä\n<em>Guide</em>",
  archived: false,
};
const book: Book = {
  templates: [
    entry,
    { ...entry, id: "alt", title: "Other" },
    { ...entry, id: "archive", archived: true },
  ],
  citations: [],
  origins: [],
  series: [],
};
const first = { id: "one", topicId: "coast", title, day: "2032-01-31", decision: "Yes", note: "Keep" };
const second = { ...first, id: "two", topicId: "studio", day: "2032-02-29" };
const rows = [
  { id: "a", meetingId: "one", text: "A" },
  { id: "b", meetingId: "one", text: "B" },
  { id: "c", meetingId: "one", text: "C" },
];
const base: Workspace = {
  schemaVersion: 4,
  fileName: "synthetic.daymark",
  writable: true,
  revision: 7,
  repositoryId: id,
  topics: [
    { id: "coast", title: "Coast" },
    { id: "studio", title: "Studio" },
  ],
  topicIds: ["coast", "studio"],
  meetings: [first, second],
  points: rows,
  replies: [{ id: "answer", pointId: "c", text: "Yes" }],
  tasks: ["local", "again", "done", "closed", "foreign"].map((task) => ({
    id: task,
    topicId: task === "foreign" ? "studio" : "coast",
    title,
    status: "todo",
  })),
  occurrences: ["local", "again", "done", "closed", "foreign"].map((task) => ({
    id: "work-" + task,
    taskId: task,
    due: task === "local" ? "2032-02-03" : null,
    planned: [],
    status: task === "done" ? "completed" : task === "closed" ? "not_relevant" : "todo",
  })),
  links: [],
  workflows: { sessionbook: book },
};

beforeEach(() => {
  const template = new DOMParser().parseFromString(source, "text/html");
  document.body.replaceChildren(
    ...Array.from(template.body.children, (child) => document.importNode(child, true)),
  );
  invoke.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Draw the real meeting using disposable host responses.
 * @param state - Snapshot override.
 * @returns Window editor.
 */
function open(state: Partial<Workspace> = {}): Editor {
  const editor = new Editor(structuredClone({ ...base, ...state }), paint);
  /** Repaint after navigation. @param target - Focus target. */
  function paint(target?: string) {
    workspace();
    const focus = editor.render();
    element(target ?? focus)?.focus();
  }
  paint();
  return editor;
}

/**
 * Send input to a visible native field.
 * @param id - Stable control ID.
 * @param value - Current input text.
 * @returns Updated control.
 */
function type(id: string, value: string) {
  const node = element<HTMLInputElement>(id);
  node.value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
  return node;
}

/** Click a named dialog command. @param name - Localized command. */
function choose(name: string): void {
  Array.from(document.querySelectorAll<HTMLButtonElement>("dialog[open] button"))
    .find((node) => node.textContent === name)!
    .click();
}

/** Check a command result after the bridge and any retry read. @returns Last non-read request. */
async function latest() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  return invoke.mock.calls
    .map((args) => args[1].request.command)
    .filter((c) => c.kind !== "read")
    .at(-1);
}

it("keeps the empty catalogue independent from meeting creation and supports cancellable edits", async () => {
  const editor = open({
    meetings: [],
    points: [],
    replies: [],
    tasks: [],
    occurrences: [],
    workflows: { sessionbook: { ...book, templates: [] } },
  });
  expect(element("suggest-point")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  element("templates").click();
  expect(document.querySelector("dialog")!.textContent).toContain("No active templates");
  element("new-template").click();
  type("template-title", "Draft");
  choose("Cancel");
  expect(editor.drafts.dirty).toBe(false);
  element("templates").click();
  element("new-template").click();
  type("template-title", title);
  type("template-category", "Folio");
  type("template-guidance", entry.guidance);
  invoke.mockResolvedValueOnce(base);
  element("save-template").click();
  expect((await latest()).edit).toMatchObject({
    kind: "template",
    title,
    category: "Folio",
    guidance: entry.guidance,
  });
  expect(document.querySelectorAll(".session-template")).toHaveLength(3);
});

it("keeps a template draft when another window changes the revision", async () => {
  open();
  element("templates").click();
  element("edit-template-tpl").click();
  expect(element<HTMLInputElement>("template-title").value).toBe(title);
  type("template-guidance", "New");
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce({ ...base, revision: 8 });
  element("save-template").click();
  await latest();
  expect(element<HTMLInputElement>("template-guidance").value).toBe("New");
  invoke.mockResolvedValueOnce(base);
  element("save-template").click();
  expect((await latest()).edit.templateId).toBe("tpl");
});

it("reorders by stable ID, archives and preserves historical wording as inert text", async () => {
  open({
    workflows: { sessionbook: { ...book, citations: [{ ...entry, pointId: "a", templateId: "tpl" }] } },
  });
  const summary = element("point-a").querySelector(".session-guide")!;
  expect(summary.textContent).toBe(entry.guidance);
  expect(summary.childElementCount).toBe(0);
  element("templates").click();
  for (const name of ["Move down", "Move up", "Archive"]) {
    invoke.mockResolvedValueOnce(base);
    choose(name);
    const change = (await latest()).edit;
    expect(change.kind).toBe(name === "Archive" ? "archive" : "moveTemplate");
    expect(change.templateId).toBe(name === "Move up" ? "alt" : "tpl");
  }
});

it("offers an independent copy if a template was archived in another window", async () => {
  open();
  element("templates").click();
  element("edit-template-tpl").click();
  type("template-title", "Draft");
  const updated = {
    ...base,
    revision: 8,
    workflows: { sessionbook: { ...book, templates: [{ ...entry, archived: true }] } },
  };
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce(updated);
  element("save-template").click();
  await latest();
  expect(element("save-template").textContent).toBe("Save as a new template");
  document.querySelector("dialog")!.close();
  element("templates").click();
  choose("Review draft");
  invoke.mockResolvedValueOnce(base);
  element("save-template").click();
  const saved = await latest();
  expect(saved.edit.templateId).toBeUndefined();
  expect(saved.edit.title).toBe("Draft");
});

it("searches on demand, matches Unicode, excludes closed and foreign tasks and never preselects", async () => {
  const editor = open();
  element("compose-point").click();
  expect(invoke).not.toHaveBeenCalled();
  expect(element<HTMLSelectElement>("agenda-task").options).toHaveLength(1);
  type("add-point", "Manual");
  expect(element<HTMLSelectElement>("agenda-task").options).toHaveLength(4);
  expect(element<HTMLButtonElement>("suggest-point").disabled).toBe(true);
  type("add-point", "");
  element("suggest-point").click();
  const search = type("suggest-query", "nonsense");
  expect(document.querySelector(".session-list")!.textContent).toContain("No matching suggestions");
  type("suggest-query", "maße 海");
  expect(document.querySelectorAll(".session-templateId")).toHaveLength(1);
  expect(document.querySelectorAll(".session-taskId")).toHaveLength(2);
  expect(element("suggest-local").textContent).toContain("Coast · 03.02.2032");
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  expect(document.activeElement!.id).toBe("suggest-local");
  expect(invoke).not.toHaveBeenCalled();
  const stale = element("suggest-local");
  document.querySelector("dialog")!.close();
  editor.show("meeting", "two");
  stale.click();
  expect(invoke).not.toHaveBeenCalled();
  element("compose-point").click();
  element("suggest-point").click();
  expect(element("suggest-local")).toBeNull();
  expect(element("suggest-foreign").textContent).toContain("Studio");
  invoke.mockResolvedValueOnce({
    ...base,
    points: [...rows, { id: "new", text: title, meetingId: "two" }],
  });
  element("suggest-foreign").click();
  expect((await latest()).edit).toEqual({ kind: "suggest", meetingId: "two", taskId: "foreign" });
  expect(document.activeElement!.id).toBe("add-reply-new");
});

it("guards the live suggestion against a competing archive and does not insert a point", async () => {
  open();
  element("compose-point").click();
  element("suggest-point").click();
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce({ ...base, revision: 8 });
  element("suggest-tpl").click();
  expect((await latest()).edit).toMatchObject({ templateId: "tpl" });
  expect(document.querySelectorAll(".agenda-row")).toHaveLength(3);
});

it("uses the original month-end anchor, supports skips, and pins an uncertain retry", async () => {
  open();
  element("repeat-meeting").click();
  expect(element("series-dates").textContent).toContain("07.02.2032");
  type("series-cadence", "monthly");
  type("series-count", "0");
  expect(element<HTMLButtonElement>("series-confirm").disabled).toBe(true);
  type("series-count", "3");
  expect(element("series-dates").textContent).toContain("31.03.2032");
  element("series-dates").querySelectorAll("input")[1].click();
  invoke.mockRejectedValueOnce("storage_error");
  element("series-confirm").click();
  const command = await latest();
  expect(command.edit).toEqual({
    kind: "repeat",
    meetingId: "one",
    cadence: "monthly",
    dates: ["2032-02-29", "2032-04-30"],
  });
  invoke.mockResolvedValueOnce(base).mockResolvedValueOnce(base);
  element("series-confirm").click();
  expect(await latest()).toEqual(command);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("keeps the original series slot visible when a meeting moves, and prevents impossible dates", async () => {
  const series = ["one", "two", "deleted"].map((meetingId) => ({
    meetingId,
    seriesId: id,
    cadence: "weekly",
    originalDay: "2032-01-02",
  }));
  const editor = open({ workflows: { sessionbook: { ...book, series } } });
  element("meeting-series").click();
  const links = document.querySelectorAll<HTMLButtonElement>("dialog>button");
  expect(links).toHaveLength(2);
  expect(links[0].textContent).toContain("Originally 02.01.2032");
  links[1].click();
  expect(editor.selected).toBe("two");
  element("reschedule-meeting").click();
  type("meeting-new-date", "31.02.2032");
  expect(element<HTMLButtonElement>("reschedule-confirm").disabled).toBe(true);
  type("meeting-new-date", "01.03.2032");
  invoke.mockResolvedValueOnce(base);
  element("reschedule-confirm").click();
  expect((await latest()).edit).toEqual({ kind: "reschedule", meetingId: "two", day: "2032-03-01" });
});

it("prevents a preview beyond year 9999 or without a dated anchor", () => {
  open({ meetings: [{ ...first, day: "9999-12-31" }] });
  element("repeat-meeting").click();
  expect(element("series-dates").textContent).toBe("");
  open({ meetings: [{ ...first, day: null }] });
  expect(element("repeat-meeting")).toBeNull();
  element("reschedule-meeting").click();
  expect(element<HTMLInputElement>("meeting-new-date").value).toBe("");
});

it("allows only explicit creation and postpones exactly the chosen unanswered subset", async () => {
  const editor = open({
    meetings: [first],
    replies: [...base.replies, { id: "blank", pointId: "a", text: "\u00a0\n" }],
  });
  element("postpone-unanswered").click();
  expect(element("postpone-count").textContent).toContain("2");
  expect(element<HTMLButtonElement>("postpone-confirm").disabled).toBe(true);
  type("postpone-target", "new");
  type("postpone-title", "Follow-up");
  choose("Cancel");
  expect(invoke).not.toHaveBeenCalled();
  element("postpone-unanswered").click();
  document.querySelector<HTMLInputElement>(".session-check input")!.click();
  expect(element("postpone-count").textContent).toContain("1");
  type("postpone-target", "new");
  type("postpone-title", "Follow-up");
  type("postpone-day", "32.01.2032");
  expect(element<HTMLButtonElement>("postpone-confirm").disabled).toBe(true);
  type("postpone-day", "29.02.2032");
  invoke.mockResolvedValueOnce(base);
  element("postpone-confirm").click();
  expect((await latest()).edit).toEqual({
    kind: "postpone",
    meetingId: "one",
    create: { title: "Follow-up", topicId: "coast", day: "2032-02-29" },
    points: [{ pointId: "b", includeAnswered: false }],
  });
  expect(editor.selected).toBe("two");
});

it("renews consent after a competing answer and pins the same target", async () => {
  open();
  element("postpone-b").click();
  type("postpone-target", "two");
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce({
    ...base,
    revision: 8,
    replies: [...base.replies, { id: "late", pointId: "b", text: "Arrived" }],
  });
  element("postpone-confirm").click();
  expect((await latest()).expectedRevision).toBe(7);
  expect(document.querySelector("blockquote")!.textContent).toBe("Arrived");
  expect(element<HTMLButtonElement>("postpone-confirm").disabled).toBe(true);
  document.querySelector<HTMLInputElement>(".session-consent")!.click();
  invoke.mockResolvedValueOnce(base);
  element("postpone-confirm").click();
  expect(await latest()).toMatchObject({
    expectedRevision: 8,
    edit: { destinationId: "two", points: [{ pointId: "b", includeAnswered: true }] },
  });
});

it("keeps the selection if a destination disappears or answers have changed", async () => {
  for (const [changes, reason] of [
    [{ meetings: [first] }, "no longer available"],
    [{ points: [] }, "selected point"],
    [{}, "current selection"],
  ] as const) {
    open();
    element("postpone-unanswered").click();
    type("postpone-target", "two");
    invoke
      .mockRejectedValueOnce("stale_revision")
      .mockResolvedValueOnce({ ...base, revision: 8, ...changes });
    element("postpone-confirm").click();
    await latest();
    expect(document.querySelector(".session-error")!.textContent).toContain(reason);
    if ("meetings" in changes) expect(element("postpone-count").textContent).toContain("2");
    choose("Cancel");
  }
});

it("links both ends by ID, blocks repeated copies and shows a missing original safely", () => {
  const origins = [
    { pointId: "copy", sourceId: "b", rootId: "b", destinationId: "two" },
    { pointId: "a", sourceId: "missing", rootId: "missing", destinationId: "one" },
  ];
  const editor = open({
    points: [...rows, { id: "copy", text: "B", meetingId: "two" }],
    workflows: { sessionbook: { ...book, origins } },
  });
  expect(element("point-a").textContent).toContain("Original meeting unavailable");
  element("postpone-b").click();
  type("postpone-target", "two");
  expect(element<HTMLButtonElement>("postpone-confirm").disabled).toBe(true);
  choose("Cancel");
  element("carry-copy").click();
  expect(editor.selected).toBe("two");
  element("carry-b").click();
  expect(editor.selected).toBe("one");
});

it("reports an empty set and keeps a read-only archive navigable", () => {
  open({ points: [rows[2]] });
  element("postpone-unanswered").click();
  expect(document.querySelector("dialog")!.textContent).toContain("No unanswered points");
  const editor = open({ writable: false });
  element("templates").click();
  expect(element("new-template")).toBeNull();
  expect(element("postpone-c")).toBeNull();
  editor.drafts.data.workflows = undefined;
  mount(editor);
});

it("suspends autosave while a modal is open and resumes the intact draft on close", async () => {
  vi.useFakeTimers();
  open();
  element("compose-note").click();
  type("meeting-note", "Changed");
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.querySelector("main")!.append(dialog);
  await vi.advanceTimersByTimeAsync(1500);
  expect(invoke).not.toHaveBeenCalled();
  dialog.remove();
  dialog.dispatchEvent(new Event("close"));
  invoke.mockResolvedValueOnce(base);
  await vi.advanceTimersByTimeAsync(1500);
  expect(invoke).toHaveBeenCalledOnce();
});
