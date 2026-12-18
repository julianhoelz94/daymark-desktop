/** @file Exercise the keyboard agenda against synthetic acknowledgements and conflicts. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";

const invoke = vi.fn();
const source = readFileSync("native-ui/index.html", "utf8");
const id = randomUUID();
const heading = "Studio " + id;
const meeting = {
  id,
  title: heading,
  topicId: "blue",
  day: "2032-01-02",
  note: "Independent",
  decision: "Confirmed",
};
const first = { id: "one", text: "Lights?", meetingId: id, awaitingReply: false };
const second = { id: "two", text: "Focus?", meetingId: id, awaitingReply: true };
const original = { id: "original", pointId: "one", text: "One" };
const another = { id: "another", pointId: "one", text: "Two\n<em>literal</em>" };
const data: Workspace = {
  schemaVersion: 3,
  repositoryId: randomUUID(),
  fileName: "studio.daymark",
  revision: 6,
  writable: true,
  topics: [
    { id: "blue", title: "Studio" },
    { id: "green", title: "Outdoor" },
  ],
  topicIds: ["blue", "green"],
  meetings: [meeting],
  points: [first, second],
  replies: [original, another],
  images: [],
  tasks: [{ id: "existing", topicId: "green", title: "Check lamps", status: "todo" }],
  occurrences: [{ id: "work", taskId: "existing", due: null, planned: [] }],
  links: [{ kind: "agenda", taskId: "existing", meetingId: id, pointId: "two", replyId: null }],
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
 * Mount a single selected meeting using the real workspace template and draft management.
 * @param state - Snapshot returned by the host.
 * @returns The mounted editor.
 */
function open(state: Workspace = data) {
  const editor = new Editor(structuredClone(state), paint);
  /**
   * Rebuild the same editor after successful mutations and keyboard navigation.
   * @param destination - Target supplied by the editor.
   */
  function paint(destination?: string) {
    workspace();
    const focus = editor.render();
    element(destination ?? focus).focus();
  }
  editor.topic = "blue";
  editor.selected = id;
  editor.view = "meeting";
  paint();
  return editor;
}

/**
 * Type text including any pasted newlines and dispatch a real bubbling input.
 * @param target - Active control ID.
 * @param value - Synthetic text.
 * @returns The active field.
 */
function type(target: string, value: string) {
  const field = element<HTMLTextAreaElement>(target);
  field.focus();
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return field;
}

/**
 * Send a cancellable key event to the current field.
 * @param key - Physical key.
 * @param options - Selection and composition modifiers.
 * @returns Whether default keyboard behavior remained enabled.
 */
function key(key: string, options: KeyboardEventInit = {}) {
  return document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...options }),
  );
}

/** Wait for queued commits and error handling to release the active screen. */
async function settle() {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  else await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.querySelector("main")!.inert).toBeFalsy();
}

/** Return the last envelope sent across the bridge. @returns Captured nested edit. */
function edit() {
  return invoke.mock.lastCall![1].request.command.edit;
}

it("creates a dated meeting from a blank title and focuses the first question", async () => {
  const editor = open();
  editor.show("new-meeting");
  type("meeting-date", "29.02.2032");
  type("meeting", "  ");
  expect(key("ArrowUp")).toBe(true);
  invoke.mockResolvedValueOnce({
    ...data,
    revision: 7,
    meetings: [{ ...meeting, id: "fresh", title: "29.02.2032", day: "2032-02-29" }],
  });
  expect(key("Enter")).toBe(false);
  await settle();
  expect(edit()).toMatchObject({ kind: "create", topicId: "blue", day: "2032-02-29" });
  expect(edit().title).toBeUndefined();
  expect(document.activeElement!.id).toBe("add-point");
  expect(element("meeting-day").textContent).toBe("29.02.2032");
});

it("keeps literal responses under the right point and prompts for missing answers", () => {
  open();
  expect(element("saved-reply").textContent).toBe("One");
  expect(element("answer-another").textContent).toBe(another.text);
  expect(element("answer-another").childElementCount).toBe(0);
  expect(element("point-two").textContent).toContain("Awaiting reply");
  expect(element("awaiting-summary").textContent).toBe("1 awaiting a reply");
  expect(element("discuss-two-existing").textContent).toBe("Check lamps");
  element("discuss-two-existing").click();
  expect(element("action-name").textContent).toBe("Check lamps");
});

it("keeps the calendar day and reading order in the document and its keyboard labels", () => {
  open({ ...data, meetings: [{ ...meeting, day: "2026-12-18" }] });
  const stamp = element<HTMLTimeElement>("meeting-stamp");
  expect(stamp.dateTime).toBe("2026-12-18");
  expect(stamp.querySelector("span[aria-hidden]")!.textContent).toBe("Friday");
  expect(stamp.querySelector("b")!.textContent).toBe("18");
  expect(stamp.querySelector("em")!.textContent).toBe("Dec 2026");
  expect(element("meeting-day").textContent).toBe("18.12.2026");
  const sections = element("meeting-view").querySelectorAll(".agenda-spread:not([hidden]), #compose");
  expect(Array.from(sections, (node) => node.id)).toEqual(["note", "discussion", "decision", "compose"]);
  const list = element("discussion");
  expect(list.querySelector(".agenda-count")!.textContent).toBe("1 unanswered");
  expect(Array.from(list.querySelectorAll(".agenda-ordinal"), (n) => n.textContent)).toEqual([
    "01",
    "02",
  ]);
  expect(element("compose-reply-two").textContent).toBe("Write a reply…");
  expect(element("compose-reply-one").getAttribute("aria-label")).toBe("Reply to point 1");
  expect(element("link-reply-original").getAttribute("aria-label")).toBe("Create action");
});

it("groups each linked task under its reply and keeps older meeting links in the footer", () => {
  const tasks = ["a", "b", "c", "d"].map((id) => ({ ...data.tasks[0], id, title: "<b>" + id }));
  const links: Workspace["links"] = tasks.map((task, index) => ({
    kind: "action",
    meetingId: id,
    pointId: "one",
    replyId: ["original", "another", "original", null][index],
    taskId: task.id,
  }));
  open({ ...data, tasks, links, writable: false });
  expect(element("linked-actions").parentElement).toBe(element("reply-original"));
  expect(element("linked-actions").querySelectorAll("button")).toHaveLength(2);
  expect(element("reply-another").querySelector("button")!.textContent).toBe("<b>b");
  expect(element("reply-another").querySelector("b")).toBeNull();
  expect(element("links").hidden).toBe(false);
  expect(element("links").querySelector("button")!.dataset.id).toBe("d");
});

it("leaves composition, selection and line breaks native, crossing rows only at boundaries", async () => {
  open();
  element("compose-reply-one").click();
  const field = type("add-reply-one", "left\nright");
  expect(key("Enter", { isComposing: true })).toBe(true);
  expect(key("Enter", { shiftKey: true })).toBe(true);
  field.setSelectionRange(0, 3);
  expect(key("ArrowDown")).toBe(true);
  field.setSelectionRange(2, 2);
  expect(key("ArrowDown")).toBe(true);
  field.setSelectionRange(0, 0);
  expect(key("ArrowUp")).toBe(true);
  field.setSelectionRange(10, 10);
  const added = { ...original, id: "more", text: field.value };
  invoke.mockResolvedValueOnce({ ...data, replies: [original, another, added] });
  expect(key("ArrowDown")).toBe(false);
  await settle();
  expect(edit().text).toBe(field.value);
  expect(document.activeElement!.id).toBe("add-reply-two");
  expect(key("ArrowUp")).toBe(false);
  expect(document.activeElement!.id).toBe(field.id);
  type(field.id, "left\nright");
  expect(document.querySelectorAll("#meeting-view textarea")).toHaveLength(1);
  expect(key("Escape")).toBe(false);
  expect(document.activeElement!.id).toBe("point-one");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(element("reply-start-one").textContent).toBe("left\nright");
  expect(element(field.id)).toBeNull();
});

it("submits a cross-topic reference and focuses its first reply", async () => {
  open();
  element("compose-point").click();
  type("agenda-task", "existing");
  type("add-point", "Another question");
  invoke.mockResolvedValueOnce({ ...data, points: [first, second, { ...second, id: "new" }] });
  key("Enter");
  await settle();
  expect(edit()).toEqual({
    kind: "point",
    meetingId: id,
    text: "Another question",
    agendaTaskId: "existing",
  });
  expect(document.activeElement!.id).toBe("add-reply-new");
});

it("selects an exact reply, preserving other drafts across immediate switching and errors", async () => {
  const editor = open();
  expect(element("action-form").hidden).toBe(true);
  element("link-reply-original").click();
  type("task", "Keep this");
  element("link-reply-another").click();
  expect(editor.reply).toBe("another");
  expect(document.activeElement!.id).toBe("task");
  expect(element<HTMLInputElement>("task").value).toBe("");
  expect(element("action-heading").textContent).toContain("point 1, reply 2");
  element("link-reply-original").click();
  expect(element<HTMLInputElement>("task").value).toBe("Keep this");
  element("dismiss-action").click();
  expect(document.activeElement!.id).toBe("reply-original");
  expect(element("action-form").hidden).toBe(true);
  element("compose-reply-two").click();
  const text = "  First\n\nSecond  ";
  type("add-reply-two", text);
  invoke.mockRejectedValueOnce("storage_error");
  key("Enter");
  await settle();
  expect(element<HTMLTextAreaElement>("add-reply-two").value).toBe(text);
  expect(edit()).toEqual({ kind: "reply", meetingId: id, pointId: "two", text });
  invoke
    .mockResolvedValueOnce({
      ...data,
      replies: [original, another, { id: "new", pointId: "two", text }],
    })
    .mockResolvedValueOnce({
      ...data,
      replies: [original, another, { id: "new", pointId: "two", text }],
    });
  key("Enter");
  await settle();
  expect(editor.reply).toBe("new");
  expect(document.activeElement!.id).toBe("add-reply-two");
});

it("edits a linked reply and moves a point without losing focus or reply identity", async () => {
  const linked: Workspace = {
    ...data,
    links: [
      ...data.links,
      { kind: "action", meetingId: id, taskId: "existing", pointId: "one", replyId: "another" },
    ],
  };
  open(linked);
  expect(element("remove-reply-another")).toBeNull();
  element("answer-another").click();
  type("reply-text-another", "Revised");
  invoke.mockResolvedValueOnce({ ...linked, replies: [original, { ...another, text: "Revised" }] });
  key("Enter");
  await settle();
  expect(edit().replyId).toBe("another");
  expect(document.activeElement!.id).toBe("reply-another");
  invoke.mockResolvedValueOnce({ ...linked, points: [second, first] });
  element("move-up-two").click();
  await settle();
  expect(edit()).toEqual({ kind: "movePoint", pointId: "two", meetingId: id, direction: "up" });
  expect(document.activeElement!.id).toBe("point-two");
  element("linked-actions").querySelector("button")!.click();
  expect(element("action-name").dataset.id).toBe("existing");
});

it("retains an escaped edit and restores focus after removing the last valid answer", async () => {
  open({ ...data, replies: [original] });
  element("saved-reply").focus();
  expect(key("Enter")).toBe(false);
  type("reply-text-original", "Pending");
  key("Escape");
  expect(element("saved-reply").textContent).toBe("Pending");
  element("remove-reply-original").click();
  expect(document.activeElement!.id).toBe("reply-text-original");
  expect(element("status").textContent).toContain("discard");
  expect(invoke).not.toHaveBeenCalled();
  element("discard-reply-text-original").click();
  expect(document.activeElement!.id).toBe("saved-reply");
  expect(element("saved-reply").textContent).toBe(original.text);
  invoke.mockResolvedValueOnce({
    ...data,
    replies: [],
    points: [{ ...first, awaitingReply: true }, second],
  });
  element("remove-reply-original").click();
  await settle();
  expect(edit().kind).toBe("removeReply");
  expect(document.activeElement!.id).toBe("add-reply-one");
  expect(element("awaiting-summary").textContent).toBe("2 awaiting a reply");
});

it("saves independent meeting text and leaves unanswered questions untouched", async () => {
  open();
  expect(key("2", { ctrlKey: true })).toBe(false);
  expect(document.activeElement!.id).toBe("meeting-note");
  type("meeting-note", "Shared\nnotes");
  invoke.mockResolvedValueOnce(data);
  key("Enter");
  await settle();
  expect(edit()).toEqual({ kind: "note", meetingId: id, text: "Shared\nnotes" });
  expect(document.activeElement!.id).toBe("meeting-decision");
  type("meeting-decision", "Go ahead");
  key("Escape");
  expect(element("decision-body").textContent).toBe("Go ahead");
  expect(key("3", { metaKey: true })).toBe(false);
  expect(element<HTMLTextAreaElement>("meeting-decision").value).toBe("Go ahead");
  invoke.mockResolvedValueOnce(data);
  key("Enter");
  await settle();
  expect(edit().kind).toBe("decision");
  expect(document.activeElement!.id).toBe("add-point");
  expect(element("awaiting-summary").textContent).toContain("1");
});

it("renders a read-only record in question order without exposing mutations", () => {
  open({ ...data, writable: false });
  expect(element("note-body").textContent).toBe("Independent");
  expect(element("decision-body").textContent).toBe("Confirmed");
  expect(element("compose").hidden).toBe(true);
  expect(element("point-two").querySelector(".agenda-waiting")!.textContent).toBe("Awaiting reply");
  expect(element("compose-reply-two")).toBeNull();
  expect(key("1", { ctrlKey: true })).toBe(true);
  element("saved-point").click();
  expect(document.querySelector("#meeting-view textarea")).toBeNull();
  expect(element("remove-reply-original")).toBeNull();
  expect(document.activeElement!.id).toBe("meeting-name");
});

it("reads legacy meetings without dates, notes or stored reply counts", () => {
  open({
    ...data,
    schemaVersion: 2,
    writable: false,
    meetings: [{ id, title: heading, topicId: "blue" }],
    points: [{ id: "one", text: first.text, meetingId: id }],
    links: [],
  });
  expect(element("meeting-day").textContent).toBe("");
  expect(element("meeting-stamp").hidden).toBe(true);
  expect(element("note").hidden).toBe(true);
  expect(element("decision").hidden).toBe(true);
  expect(element("awaiting-summary").textContent).toBe("0 awaiting a reply");
  expect(document.querySelector(".agenda-count")).toBeNull();
});

it("keeps a staged action on its exact reply during a removal attempt", () => {
  open();
  element("link-reply-original").click();
  type("task", "Keep this");
  element("link-reply-another").click();
  element("remove-reply-original").click();
  expect(document.activeElement!.id).toBe("task");
  expect(element<HTMLInputElement>("task").value).toBe("Keep this");
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps answers visible without offering new linked actions for an archived topic", () => {
  const editor = open();
  element("link-reply-original").click();
  expect(element("action-form").hidden).toBe(false);
  editor.drafts.data.topics[0].archived = true;
  editor.paint();
  expect(element("saved-reply").textContent).toBe("One");
  expect(element("link-reply-original").hidden).toBe(true);
  expect(element("action-form").hidden).toBe(true);
});

it("keeps meeting shortcuts local and lets unrelated or modified keys through", () => {
  open({ ...data, tasks: [], links: [], occurrences: [] });
  expect(key("1", { ctrlKey: true, isComposing: true })).toBe(true);
  expect(key("2", { metaKey: true, shiftKey: true })).toBe(true);
  expect(key("3", { ctrlKey: true, altKey: true })).toBe(true);
  expect(key("4", { ctrlKey: true })).toBe(true);
  expect(key("1", { metaKey: true })).toBe(false);
  expect(element("agenda-task")).toBeNull();
  expect(document.activeElement!.id).toBe("add-point");
  expect(key("ArrowUp")).toBe(false);
  expect(document.activeElement!.id).toBe("add-reply-two");
  expect(key("ArrowDown")).toBe(false);
  expect(document.activeElement!.id).toBe("add-point");
  expect(key("ArrowDown")).toBe(true);
  expect(key("Escape")).toBe(false);
  expect(document.activeElement!.id).toBe("meeting-name");
  expect(invoke).not.toHaveBeenCalled();
});

it("renames a meeting directly and edits a question without disturbing its replies", async () => {
  open();
  expect(key("Alt")).toBe(true);
  expect(key("Enter")).toBe(false);
  type("rename", "Renamed");
  invoke.mockResolvedValueOnce({ ...data, meetings: [{ ...meeting, title: "Renamed" }] });
  key("Enter");
  await settle();
  expect(invoke.mock.lastCall![1].request.command).toMatchObject({
    kind: "rename",
    meetingId: id,
    title: "Renamed",
  });
  expect(element("meeting-name").textContent).toBe("Renamed");
  element("saved-point").click();
  type("point-text-one", "A different question");
  invoke.mockResolvedValueOnce({
    ...data,
    points: [{ ...first, text: "A different question" }, second],
  });
  key("Enter");
  await settle();
  expect(edit()).toEqual({ kind: "point", meetingId: id, pointId: "one", text: "A different question" });
  expect(element("saved-reply").textContent).toBe("One");
  expect(document.activeElement!.id).toBe("add-reply-one");
});

it("defers automatic saves while composing and restores a multiline selection", async () => {
  vi.useFakeTimers();
  open();
  element("compose-note").click();
  const field = type("meeting-note", "Start");
  await vi.advanceTimersByTimeAsync(800);
  field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  type("meeting-note", "Start\n東京");
  expect(key("Enter")).toBe(true);
  await vi.advanceTimersByTimeAsync(1400);
  expect(invoke).not.toHaveBeenCalled();
  field.setSelectionRange(6, 8, "backward");
  field.scrollTop = 42;
  field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(1099);
  expect(invoke).not.toHaveBeenCalled();
  invoke.mockResolvedValueOnce({ ...data, meetings: [{ ...meeting, note: field.value }] });
  await vi.advanceTimersByTimeAsync(1);
  expect(edit()).toEqual({ kind: "note", meetingId: id, text: "Start\n東京" });
  const saved = element<HTMLTextAreaElement>("meeting-note");
  expect(document.activeElement).toBe(saved);
  expect(saved).not.toBe(field);
  expect(saved.selectionStart).toBe(6);
  expect(saved.selectionEnd).toBe(8);
  expect(saved.selectionDirection).toBe("backward");
  expect(saved.scrollTop).toBe(42);
  await vi.advanceTimersByTimeAsync(1500);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("lets Escape keep a title draft without creating a meeting after a pause", async () => {
  vi.useFakeTimers();
  const editor = open();
  editor.show("new-meeting");
  type("meeting", "A draft");
  await vi.advanceTimersByTimeAsync(200);
  key("Escape");
  expect(document.activeElement!.id).toBe("new-meeting-title");
  await vi.advanceTimersByTimeAsync(1400);
  expect(invoke).not.toHaveBeenCalled();
  expect(editor.drafts.hasDraft("meeting-form", "blue")).toBe(true);
  expect(element<HTMLInputElement>("meeting").value).toBe("A draft");
});

it("clears an existing note but never inserts a blank question on a pause", async () => {
  vi.useFakeTimers();
  open();
  element("note-body").click();
  type("meeting-note", "");
  invoke.mockResolvedValueOnce({ ...data, meetings: [{ ...meeting, note: "" }] });
  await vi.advanceTimersByTimeAsync(1100);
  expect(edit()).toEqual({ kind: "note", meetingId: id, text: "" });
  element("compose-point").click();
  expect(element("note").hidden).toBe(true);
  type("add-point", "  \n ");
  await vi.advanceTimersByTimeAsync(1400);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(document.activeElement!.id).toBe("add-point");
});

it("continues an automatically saved answer under its new ID", async () => {
  vi.useFakeTimers();
  open();
  element("compose-reply-two").click();
  type("add-reply-two", "More");
  await vi.advanceTimersByTimeAsync(700);
  type("add-reply-two", "More thoughts");
  await vi.advanceTimersByTimeAsync(500);
  expect(invoke).not.toHaveBeenCalled();
  const reply = { id: "fresh", pointId: "two", text: "More thoughts" };
  invoke.mockResolvedValueOnce({ ...data, replies: [original, another, reply] });
  await vi.advanceTimersByTimeAsync(600);
  expect(document.activeElement!.id).toBe("reply-text-fresh");
  expect(edit().replyId).toBeUndefined();
  type("reply-text-fresh", "More thoughts here");
  invoke.mockResolvedValueOnce({
    ...data,
    replies: [original, another, { ...reply, text: "More thoughts here" }],
  });
  key("Enter");
  await settle();
  expect(edit().replyId).toBe("fresh");
  expect(element("answer-fresh").textContent).toBe("More thoughts here");
  expect(document.activeElement!.id).toBe("add-reply-two");
});

it("saves a note before a new command and follows a list entry by stable ID", async () => {
  const next = { ...meeting, id: "later" };
  const state = { ...data, meetings: [meeting, next] };
  open(state);
  element("note-body").click();
  type("meeting-note", "Revised");
  invoke.mockResolvedValueOnce(state);
  element("compose-decision").click();
  await settle();
  expect(edit()).toEqual({ kind: "note", meetingId: id, text: "Revised" });
  expect(document.activeElement!.id).toBe("meeting-decision");
  type("meeting-decision", "Review next week");
  invoke.mockResolvedValueOnce({ ...data, meetings: [next, meeting] });
  element("meetings").querySelector<HTMLButtonElement>('[data-id="later"]')!.click();
  await settle();
  expect(edit().kind).toBe("decision");
  expect(element("meeting-name").dataset.id).toBe("later");
});

it("blocks navigation after a failed automatic write and retries the original intent", async () => {
  vi.useFakeTimers();
  open();
  element("compose-note").click();
  type("meeting-note", "Preserve");
  invoke.mockRejectedValueOnce("storage_error");
  await vi.advanceTimersByTimeAsync(1100);
  expect(element("status").classList.contains("error")).toBe(true);
  expect(document.activeElement!.id).toBe("meeting-note");
  const request = invoke.mock.lastCall![1].request;
  invoke.mockRejectedValueOnce("storage_error");
  element("compose-point").click();
  await settle();
  expect(invoke.mock.lastCall![1].request).toEqual(request);
  expect(element<HTMLTextAreaElement>("meeting-note").value).toBe("Preserve");
  expect(element("add-point")).toBeNull();
  invoke.mockResolvedValueOnce(data).mockResolvedValueOnce(data);
  key("Enter");
  await settle();
  expect(invoke.mock.calls[2][1].request).toEqual(request);
  expect(document.activeElement!.id).toBe("meeting-decision");
});

it("protects a competing note until the user resolves the stale write", async () => {
  vi.useFakeTimers();
  open();
  element("compose-note").click();
  type("meeting-note", "Local");
  const newer = { ...data, revision: 7, meetings: [{ ...meeting, note: "From another window" }] };
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce(newer);
  await vi.advanceTimersByTimeAsync(1100);
  expect(invoke.mock.lastCall![1].request.command.kind).toBe("read");
  expect(element<HTMLTextAreaElement>("meeting-note").value).toBe("Local");
  const choices = document.querySelector<HTMLElement>(".draft-conflict")!;
  expect(choices.textContent).toContain("From another window");
  type("meeting-note", "My revision");
  await vi.advanceTimersByTimeAsync(1400);
  expect(invoke).toHaveBeenCalledTimes(2);
  choices.querySelector("button")!.click();
  invoke.mockResolvedValueOnce({ ...newer, meetings: [{ ...meeting, note: "My revision" }] });
  key("Enter");
  await settle();
  expect(invoke.mock.lastCall![1].request.command.expectedRevision).toBe(7);
  expect(edit().text).toBe("My revision");
  expect(element("note-body").textContent).toBe("My revision");
});

it("keeps typing during a slow automatic write and commits the later text on Enter", async () => {
  vi.useFakeTimers();
  open();
  element("compose-reply-two").click();
  const field = type("add-reply-two", "First");
  let finish!: (value: Workspace) => void;
  const waiting = new Promise<Workspace>((resolve) => {
    finish = resolve;
  });
  invoke.mockReturnValueOnce(waiting);
  await vi.advanceTimersByTimeAsync(1100);
  expect(field.closest("[inert]")).toBeNull();
  expect(edit().text).toBe("First");
  type(field.id, "First plus extra");
  key("Enter");
  const fresh = { id: "more", text: "First", pointId: "two" };
  invoke.mockResolvedValueOnce({
    ...data,
    revision: 8,
    replies: [original, another, { ...fresh, text: field.value }],
  });
  finish({ ...data, revision: 7, replies: [original, another, fresh] });
  await vi.advanceTimersByTimeAsync(50);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(edit()).toMatchObject({ replyId: "more", text: "First plus extra" });
  expect(element("answer-more").textContent).toBe("First plus extra");
  expect(document.activeElement!.id).toBe("add-reply-two");
});

it("commits an in-progress paragraph before following a day in a different month", async () => {
  const editor = open();
  element("note-body").click();
  element("month-next").click();
  const day = element("month").querySelector<HTMLButtonElement>(".fm-date:not(.fm-outside)")!;
  const date = day.dataset.date;
  expect(date?.slice(0, 7)).not.toBe("2032-01");
  type("meeting-note", "Final paragraph");
  invoke.mockResolvedValueOnce({ ...data, meetings: [{ ...meeting, note: "Final paragraph" }] });
  day.click();
  await settle();
  expect(edit()).toMatchObject({ kind: "note", text: "Final paragraph" });
  expect(editor.view).toBe("week");
  expect(editor.calendar.anchor).toBe(date);
  expect(element("month").querySelector<HTMLElement>('[aria-pressed="true"]')?.dataset.date).toBe(date);
});

it("commits before taking a search result to a task in another topic", async () => {
  vi.useFakeTimers();
  const editor = open();
  element("note-body").click();
  const search = element<HTMLInputElement>("search-query");
  search.value = "Check lamps";
  search.dispatchEvent(new Event("input"));
  vi.runAllTimers();
  type("meeting-note", "Keep this change");
  invoke.mockResolvedValueOnce(data);
  element("search-results").querySelector("button")!.click();
  await settle();
  expect(edit()).toMatchObject({ kind: "note", text: "Keep this change" });
  expect(editor.topic).toBe("green");
  expect(editor.selected).toBe("existing");
});

it("keeps the previous filter if a note cannot save, then resumes the next change", async () => {
  const editor = open();
  element("note-body").click();
  type("meeting-note", "Keep on error");
  const select = element<HTMLSelectElement>("topics");
  invoke.mockRejectedValueOnce("storage_error");
  select.value = "*";
  select.dispatchEvent(new Event("change"));
  await settle();
  expect(editor.topic).toBe("blue");
  expect(select.value).toBe("blue");
  expect(element<HTMLInputElement>("meeting-note").value).toBe("Keep on error");
  invoke.mockResolvedValueOnce(data).mockResolvedValueOnce(data);
  select.value = "green";
  select.dispatchEvent(new Event("change"));
  await settle();
  expect(editor.topic).toBe("green");
  expect(invoke.mock.calls[1][1].request).toEqual(invoke.mock.calls[0][1].request);
});

it("retains a destination from the next page of the meeting list after a save", async () => {
  const rest = Array.from({ length: 50 }, (_, i) => ({ ...meeting, id: "page-" + i }));
  const state = { ...data, meetings: [meeting, ...rest] };
  const editor = open(state);
  element("note-body").click();
  element("meetings").querySelector<HTMLButtonElement>("button:last-child")!.click();
  type("meeting-note", "Before leaving");
  invoke.mockResolvedValueOnce(state);
  element("meetings").querySelector<HTMLButtonElement>('[data-id="page-49"]')!.click();
  await settle();
  expect(edit()).toMatchObject({ kind: "note", text: "Before leaving" });
  expect(editor.selected).toBe("page-49");
});

it("offers the writing tools with slash without taking punctuation from the writer", () => {
  open();
  expect(key("/", { isComposing: true })).toBe(true);
  expect(key("a")).toBe(true);
  expect(key("/")).toBe(false);
  expect(document.activeElement!.id).toBe("compose-point");
  expect(element("compose-decision").getAttribute("aria-keyshortcuts")).toBe("Control+3 Meta+3");
  element("compose-note").click();
  expect(key("/")).toBe(true);
  expect(document.activeElement!.id).toBe("meeting-note");
});
