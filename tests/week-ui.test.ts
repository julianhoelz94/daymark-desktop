/** @file Exercise the Week board against synthetic command acknowledgements. */
// @vitest-environment jsdom
import { File as ClipboardFile } from "node:buffer";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { editWeek, restorePlan, week } from "../native-ui/week";
import { Plan } from "../native-ui/plan";

const task = {
  id: "task",
  title: "A long <b>title</b>",
  topicId: "job",
  status: "todo" as const,
  priority: 3,
  focus: true,
};
const first = {
  taskId: task.id,
  id: "a",
  planned: ["2032-01-02", "2032-01-04"],
  due: "2032-01-07",
  originalKey: "2032-01-02",
  status: "in_progress" as const,
};
const data: Workspace = {
  repositoryId: "cove",
  fileName: "Cove.daymark",
  revision: 4,
  schemaVersion: 3,
  writable: true,
  topics: [{ id: "job", title: "Work", color: "#1e765f" }],
  topicIds: ["job"],
  tasks: [task, { id: "other", topicId: "job", title: "No plan", status: "todo" }],
  meetings: [
    { id: "meeting", topicId: "job", title: "Team", day: "2032-01-01" },
    { id: "two", topicId: "job", title: "Other" },
  ],
  points: [{ id: "point", meetingId: "meeting", text: "A" }],
  replies: [{ id: "reply", pointId: "point", text: "B" }],
  links: [
    { kind: "action", taskId: "task", meetingId: "meeting", pointId: "point", replyId: "reply" },
    { kind: "agenda", taskId: "task", meetingId: "meeting", pointId: "point", replyId: null },
    { kind: "action", taskId: "other", meetingId: "two", pointId: null, replyId: null },
  ],
  occurrences: [
    first,
    { taskId: "task", id: "b", planned: ["2032-01-02"], due: "2032-01-02" },
    { taskId: "other", id: "c", planned: [], due: null },
  ],
};
const moved = {
  ...data,
  revision: 5,
  occurrences: [{ ...first, planned: ["2032-01-04", "2032-01-05"] }, ...data.occurrences.slice(1)],
};
const invoke = vi.fn();
const page = new DOMParser().parseFromString(readFileSync("native-ui/index.html", "utf8"), "text/html");
let editor: Editor;
beforeEach(() => {
  invoke.mockReset().mockResolvedValue(data);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.replaceChildren(
    ...Array.from(page.body.children, (child) => document.importNode(child, true)),
  );
  editor = new Editor(data, paint);
  editor.topic = "job";
  editor.calendar = { anchor: "2032-01-02", workdays: false };
  editor.chooseTopic = vi.fn();
  editor.openRecord = vi.fn();
  editor.show = vi.fn();
  editor.view = "week";
  paint();
});
afterEach(() => vi.unstubAllGlobals());

/**
 * Isolate rendering from unrelated session and tab services.
 * @param focus - Requested keyboard destination.
 */
function paint(focus?: string): void {
  workspace();
  if (editor.view === "week") {
    const destination = week(editor);
    element(focus ?? destination).focus();
  } else {
    const item = editor.drafts.data.occurrences.find((o) => o.id === editor.calendar.occurrence)!;
    element("action-view").hidden = false;
    editWeek(editor, item);
    if (focus) element(focus).focus();
  }
}

/**
 * Open a single instance in the task detail editor.
 * @param occurrence - Instance ID.
 */
function detail(occurrence = "a"): void {
  editor.calendar.occurrence = occurrence;
  editor.view = "action";
  paint();
}

/**
 * Return a field or control by CSS selector.
 * @param selector - Stable selector.
 * @returns Matched element.
 */
function find(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}

/** Wait for the active write to complete before checking the next form. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(find("main").inert).toBeFalsy();
}

/**
 * Submit one UI action.
 * @param selector - Button selector.
 * @param response - Optional replacement data.
 */
async function click(selector: string, response?: Workspace): Promise<void> {
  if (response) invoke.mockResolvedValueOnce(response);
  find(selector).click();
  await settle();
}

/**
 * Change one control as a keyboard user would.
 * @param id - Stable control ID.
 * @param value - Typed input.
 */
function enter(id: string, value: string): void {
  const input = element<HTMLInputElement>(id);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Read the last command sent to the synthetic bridge. @returns Captured intent. */
function last() {
  return invoke.mock.lastCall![1].request.command;
}

it("navigates with keyboard and workday filter without writing, retaining weekend work", async () => {
  expect(element("week-heading").textContent).toContain("29.12.2031");
  expect(find(".week-card").textContent).toContain(task.title);
  expect(find(".week-card").querySelector("b")).toBeNull();
  expect(find(".week-flags").textContent).toContain("In progress · High · In focus · Recurring");
  expect(find("[data-role=both]").textContent).toContain("PlannedDue");
  expect(find(".week-counts").textContent).toContain("This week · 3 total · 3 planned · 1 due");
  await click("#week-workdays");
  expect(document.querySelectorAll(".week-column")).toHaveLength(5);
  expect(find(".week-counts").textContent).toContain("Hidden on weekends · 1");
  await click("#week-workdays");
  expect(document.querySelectorAll(".week-column")).toHaveLength(7);
  await click("#week-next");
  expect(find("[data-role=due]").textContent).toContain("02.01.2032, 04.01.2032");
  await click("#week-later");
  await click("#week-earlier");
  await click("#week-previous");
  await click("#week-today");
  enter("week-jump", "31.02.2032");
  await click("#week-jump-save");
  expect(element("status").textContent).toContain("DD.MM.YYYY");
  enter("week-jump", "29.02.2032");
  await click("#week-jump-save");
  expect(find(".week-column:last-child").textContent).toContain("29.02.2032");
  await click(".week-unassigned button");
  expect(editor.openRecord).toHaveBeenCalledWith("action", "other", "week-add");
  await click("#week-back");
  expect(editor.chooseTopic).toHaveBeenCalledWith("job");
  expect(invoke).not.toHaveBeenCalled();
});

it("distinguishes deadline-only cards, exposes outside plans, and supports an explicit calendar assignment", async () => {
  await click("#week-next");
  expect(find("[data-role=due]").draggable).toBe(false);
  await click(".week-pick");
  expect(document.activeElement).toBe(element("week-card-date"));
  expect(find("#week-card-date-form .calendar").getAttribute("aria-label")).toContain("Plan for");
  await click("#week-card-date-form button:last-child");
  expect(element("week-card-date")).toBeNull();
  await click(".week-pick");
  enter("week-card-date", "08.01.2032");
  await click("#week-card-date-save");
  expect(last().edit).toEqual({ field: "plan", value: "2032-01-08", taskId: "task", occurrenceId: "a" });
  expect(element("week-undo")).toBeNull();
});

it("opens the right occurrence and dated links even when another instance has the same title", async () => {
  await click("[data-occurrence=b] .week-title");
  expect(editor.calendar.occurrence).toBe("b");
  expect(editor.openRecord).toHaveBeenCalledWith("action", "task", undefined);
  expect(find(".week-card details").textContent).toContain("Agenda · 01.01.2032 · Team");
  const controls = find(".week-card details").querySelectorAll("button");
  controls[0].click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "meeting", "saved-reply");
  controls[1].click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "meeting", "point-point");
  controls[2].click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("action", "task", "week-due");
  detail("c");
  await click("#week-edit button.link");
  expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "two", "meeting-name");
  await click("#week-show");
  expect(editor.show).toHaveBeenCalledWith("week");
});

it("moves across weeks by local drag and uses a revision-checked inverse outside text fields", async () => {
  const source = find(".week-card"),
    target = element("week-next-monday");
  target.dispatchEvent(new Event("dragover"));
  target.dispatchEvent(new Event("drop"));
  source.dispatchEvent(new Event("dragstart"));
  target.dispatchEvent(new Event("dragover"));
  expect(target.classList.contains("week-over")).toBe(true);
  target.dispatchEvent(new Event("dragleave"));
  source.dispatchEvent(new Event("dragend"));
  target.dispatchEvent(new Event("drop"));
  expect(invoke).not.toHaveBeenCalled();
  source.dispatchEvent(Object.assign(new Event("dragstart"), { dataTransfer: { setData: vi.fn() } }));
  invoke.mockResolvedValueOnce(moved);
  target.dispatchEvent(new Event("drop"));
  await settle();
  expect(last()).toMatchObject({
    kind: "move",
    occurrenceId: "a",
    from: "2032-01-02",
    to: "2032-01-05",
  });
  expect(element("week-undo")).toBeTruthy();
  const options = { bubbles: true, ctrlKey: true, key: "z" };
  element("week-jump").dispatchEvent(new KeyboardEvent("keydown", options));
  expect(invoke).toHaveBeenCalledTimes(1);
  element("week-heading").dispatchEvent(new KeyboardEvent("keydown", options));
  await settle();
  expect(last()).toMatchObject({
    kind: "move",
    from: "2032-01-05",
    to: "2032-01-02",
    expectedRevision: 5,
  });
  expect(element("status").textContent).toContain("Original plan restored");
});

it("undoes a consolidation by adding only the original day, including from the task detail", async () => {
  await click(".week-pick");
  enter("week-card-date", "04.01.2032");
  const combined = { ...data, revision: 5, occurrences: [{ ...first, planned: ["2032-01-04"] }] };
  await click("#week-card-date-save", combined);
  await click("#week-undo");
  expect(last().edit).toMatchObject({ field: "plan", value: "2032-01-02" });
  detail();
  const plan = new Plan();
  const select = element<HTMLSelectElement>("move-from");
  select.add(new Option("Friday", "2032-01-02"));
  element<HTMLInputElement>("move-to").value = "04.01.2032";
  plan.remember(first, 5);
  plan.mount(combined.occurrences[0], 5, (day) => restorePlan(editor, first, day));
  await click("#undo-move");
  expect(last().edit).toMatchObject({ field: "plan", value: "2032-01-02" });
});

it("adds and removes one day, edits just the deadline, and retains independent unsaved values", async () => {
  detail();
  enter("week-due", "29.02.2032");
  enter("week-add", "08.01.2032");
  await click("#week-add-save");
  expect(last().edit).toMatchObject({ field: "plan", value: "2032-01-08" });
  expect(element<HTMLInputElement>("week-due").value).toBe("29.02.2032");
  await click("#week-due-save");
  expect(last().edit).toMatchObject({ field: "deadline", value: "2032-02-29" });
  await click("#week-clear");
  expect(last().edit).toMatchObject({ field: "deadline", value: null });
  await click("[aria-label='Remove plan for 02.01.2032']");
  expect(last().edit).toMatchObject({ field: "unplan", value: "2032-01-02" });
  editor.drafts.data = { ...data, occurrences: [{ ...first, planned: ["2032-01-04"] }] };
  editor.calendar.workdays = true;
  detail();
  await click("#week-show");
  expect(editor.calendar.workdays).toBe(false);
});

it("saves status on one occurrence, task preferences, and only confirmed deletion", async () => {
  detail();
  enter("week-status", "completed");
  await settle();
  expect(last().edit).toMatchObject({ field: "status", value: "completed", occurrenceId: "a" });
  enter("week-priority", "2");
  await settle();
  expect(last().edit).toMatchObject({ field: "priority", value: 2 });
  await click("#week-focus");
  expect(last().edit).toMatchObject({ field: "focus", value: false });
  await click("#week-delete");
  (document.activeElement as HTMLElement).click();
  expect(document.activeElement).toBe(element("week-delete"));
  expect(invoke).toHaveBeenCalledTimes(3);
  await click("#week-delete");
  await click("#week-delete-confirm");
  expect(last().edit).toMatchObject({ field: "delete", value: true });
  expect(editor.chooseTopic).toHaveBeenCalledWith("job");
});

it("links a bounded PNG and only removes the displayed hash", async () => {
  detail("c");
  const input = element<HTMLInputElement>("week-png");
  input.dispatchEvent(new Event("change"));
  await settle();
  expect(invoke).not.toHaveBeenCalled();
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  Object.defineProperty(input, "files", {
    value: [new ClipboardFile([pixel], "pixel.png", { type: "image/png" })],
  });
  invoke.mockResolvedValueOnce({
    ...data,
    images: [{ taskId: "other", hash: "verified", size: pixel.length }],
  });
  input.dispatchEvent(new Event("change"));
  await settle();
  expect(last().edit.field).toBe("attach");
  expect(last().edit.value === pixel.toString("base64")).toBe(true);
  await click("#week-detach");
  expect(last().edit).toMatchObject({ field: "detach", value: "verified" });
});

it("limits read-only appointments to navigation and disables dates beyond the supported range", async () => {
  editor.drafts.data = { ...data, writable: false };
  editor.topic = "*";
  paint();
  expect(find(".week-counts").textContent).toContain("All topics");
  expect(find(".week-card").draggable).toBe(false);
  expect(document.querySelector(".week-pick")).toBeNull();
  await click(".week-unassigned button");
  expect(editor.openRecord).toHaveBeenCalledWith("action", "other", undefined);
  enter("week-jump", "31.12.9999");
  await click("#week-jump-save");
  expect(element<HTMLButtonElement>("week-next").disabled).toBe(true);
  detail();
  expect(element("week-delete")).toBeNull();
  expect(element("week-show")).toBeTruthy();
});

it("keeps the original typed destination for review if a source changed in another window", async () => {
  await click(".week-pick");
  enter("week-card-date", "06.01.2032");
  editor.paint();
  expect(element<HTMLInputElement>("week-card-date").value).toBe("06.01.2032");
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce(moved);
  await click("#week-card-date-save");
  expect(last().kind).toBe("read");
  expect(element("week-card-date").textContent).toContain("06.01.2032");
  expect(element("week-card-date-save")).toBeNull();
  await click("#week-discard");
  expect(editor.drafts.dirty).toBe(false);
});

it("refreshes stale direct changes and retains current data after an I/O failure", async () => {
  detail();
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce(moved);
  await click("#week-focus");
  expect(element("status").textContent).toContain("Another window");
  expect(editor.drafts.data.revision).toBe(5);
  invoke.mockRejectedValueOnce("storage_error");
  await click("#week-focus");
  expect(element("status").textContent).toContain("Check the drive");
  expect(last().expectedRevision).toBe(5);
  editor.calendar.anchor = "malformed";
  editor.view = "week";
  paint();
  expect(document.querySelectorAll(".week-column")).toHaveLength(7);
});
