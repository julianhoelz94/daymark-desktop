/** @file Exercise the real composer, completion command and independently recoverable meeting drafts. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";

const source = readFileSync("native-ui/index.html", "utf8");
const invoke = vi.fn();
const answer = { id: "paper", pointId: "stock", text: "Blue paper" };
const corrected = { ...answer, text: "Cream paper" };
const data: Workspace = {
  repositoryId: "press",
  fileName: "Studio.daymark",
  schemaVersion: 4,
  revision: 4,
  writable: true,
  topicIds: ["topic"],
  topics: [{ id: "topic", title: "Studio" }],
  meetings: [{ id: "first", title: "Review", topicId: "topic", day: "2026-12-18" }],
  points: [{ id: "stock", meetingId: "first", text: "Which stock?" }],
  replies: [answer],
  tasks: [],
  occurrences: [],
  links: [],
  workflows: { timeline: { days: 30, bin: [], completed: {}, events: [] } },
};
let editor: Editor;

/** Mount the current meeting, including conflict controls and pending text. */
function paint(): void {
  workspace();
  editor.render();
}

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const doc = new DOMParser().parseFromString(source, "text/html");
  document.body.replaceChildren(...Array.from(doc.body.children, (n) => document.importNode(n, true)));
  editor = new Editor(structuredClone(data), paint);
  paint();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Start an edit and immediately request completion before the autosave delay. */
function correctAndComplete(): void {
  element("saved-reply").click();
  const input = element<HTMLTextAreaElement>("reply-text-paper");
  input.value = corrected.text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  Array.from(element("meeting-commands").querySelectorAll("button"))
    .find((node) => node.textContent === "Complete meeting")!
    .click();
}

it("waits for the corrected reply acknowledgement before completing the same meeting", async () => {
  const saved = { ...data, revision: 5, replies: [corrected] };
  const completed = {
    ...saved,
    revision: 6,
    workflows: { timeline: { ...data.workflows!.timeline!, completed: { first: 1000 } } },
  };
  let acknowledge!: (value: Workspace) => void;
  invoke
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    )
    .mockResolvedValueOnce(completed);
  correctAndComplete();
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke.mock.calls[0][1].request.command).toMatchObject({
    kind: "agenda",
    expectedRevision: 4,
    edit: { kind: "reply", meetingId: "first", replyId: answer.id, text: corrected.text },
  });
  acknowledge(saved);
  await vi.advanceTimersByTimeAsync(2000);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.calls[1][1].request.command).toMatchObject({
    kind: "workflow",
    feature: "timeline",
    expectedRevision: 5,
    edit: { kind: "complete", meetingId: "first" },
  });
  expect(editor.drafts.dirty).toBe(false);
  expect(element("saved-reply").textContent).toBe(corrected.text);
  expect(element("timeline-completed").textContent).toContain("Completed");
});

it("retains a failed correction without sending completion", async () => {
  invoke.mockRejectedValueOnce("storage_error");
  correctAndComplete();
  await vi.advanceTimersByTimeAsync(2000);
  expect(invoke).toHaveBeenCalledOnce();
  expect(editor.drafts.dirty).toBe(true);
  expect(element<HTMLTextAreaElement>("reply-text-paper").value).toBe(corrected.text);
  expect(element("timeline-completed")).toBeNull();
});

it("requires a fresh decision after a competing correction", async () => {
  invoke
    .mockRejectedValueOnce("stale_revision")
    .mockResolvedValueOnce({ ...data, revision: 5, replies: [{ ...answer, text: "Green paper" }] });
  correctAndComplete();
  await vi.advanceTimersByTimeAsync(2000);
  expect(element<HTMLTextAreaElement>("reply-text-paper").value).toBe(corrected.text);
  expect(document.querySelector(".composer .draft-conflict")!.textContent).toContain("Green paper");
  Array.from(element("meeting-commands").querySelectorAll("button"))
    .find((node) => node.textContent === "Complete meeting")!
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(element("status").textContent).toContain("competing edit");
  expect(element("timeline-completed")).toBeNull();
});

it("offers each missing parent draft independently with exact text and the selected agenda task", async () => {
  const notes = "Local <b>draft</b>\n next line";
  const draft = {
    "rename-form:lost": { base: {}, fields: { rename: "Working title" } },
    "agenda-meeting-note:lost": { base: {}, fields: { "meeting-note": notes } },
    "agenda-meeting-decision:lost": { base: {}, fields: { "meeting-decision": "Approved" } },
    "agenda-add-point:lost": { base: {}, fields: { "add-point": "Discuss", "agenda-task": "linked" } },
    "agenda-point-text-gone:gone": { base: {}, fields: { "point-text-gone": "Question" } },
    "agenda-add-reply-gone:gone": { base: {}, fields: { "add-reply-gone": "Waiting" } },
    "agenda-add-point:first": { base: {}, fields: { "add-point": "Other draft" } },
    "agenda-add-reply-stock:stock": { base: {}, fields: { "add-reply-stock": "Other answer" } },
  };
  editor.drafts.load({ forms: draft, images: {} });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { platform: "Linux", clipboard: { writeText } });
  paint();
  const banners = element("draft-recovery");
  expect(banners.children).toHaveLength(6);
  expect(Array.from(banners.querySelectorAll("textarea"), (field) => field.value)).toEqual([
    "Working title",
    notes,
    "Approved",
    "Discuss",
    "Question",
    "Waiting",
  ]);
  expect(banners.querySelector("input")!.value).toBe("linked");
  const note = banners.children[1];
  note.querySelector("button")!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(writeText).toHaveBeenCalledWith(notes);
  note.querySelector<HTMLButtonElement>(".danger")!.click();
  expect(editor.drafts.hasDraft("agenda-meeting-note", "lost")).toBe(false);
  expect(editor.drafts.hasDraft("agenda-meeting-decision", "lost")).toBe(true);
  expect(editor.drafts.hasDraft("agenda-add-point", "first")).toBe(true);
  expect(editor.drafts.hasDraft("agenda-add-reply-stock", "stock")).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
});
