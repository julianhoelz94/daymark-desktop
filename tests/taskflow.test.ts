/** @file Exercise task commands, accessible review, cadence previews and open-list semantics. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { mount } from "../native-ui/taskflow";
import { bindTaskMenu, commands, setStatus } from "../native-ui/taskflow-control";
import { review } from "../native-ui/taskflow-scope";
import { repeat } from "../native-ui/taskflow-series";
import { descendants, visibleChild, type Series } from "../native-ui/taskflow-state";
import { project } from "../native-ui/week-days";
import { editWeek } from "../native-ui/week-edit";

const template = new DOMParser().parseFromString(
  readFileSync("native-ui/index.html", "utf8"),
  "text/html",
);
const start = "2028-01-31";
const rule: Series["rule"] = {
  start,
  stop: null,
  weekdays: [],
  frequency: "daily",
  interval: 1,
  missed: "one",
};
const series: Series = { taskId: "a", rule, through: start, ended: false };
const base: Workspace = {
  repositoryId: "studio",
  fileName: "Studio.daymark",
  revision: 5,
  schemaVersion: 4,
  writable: true,
  topics: [{ id: "work", title: "Studio" }],
  topicIds: ["work"],
  meetings: [],
  points: [],
  replies: [],
  links: [],
  tasks: ["a", "c", "b", "d", "f"].map((id) => ({
    id,
    topicId: "work",
    title: "Job " + id,
    status: id === "d" ? "not_relevant" : "todo",
  })),
  occurrences: ["a", "c", "b", "d", "f"].map((taskId) => ({
    id: "row-" + taskId,
    taskId,
    planned: [start],
    due: null,
    status: taskId === "d" ? "not_relevant" : "todo",
  })),
  workflows: {
    taskflow: {
      edges: [
        { taskId: "a", parentId: null, followsId: null, hidden: true },
        { taskId: "c", parentId: "a", followsId: null, hidden: false },
        { taskId: "b", parentId: "c", followsId: null, hidden: false },
        { taskId: "d", parentId: "a", followsId: null, hidden: false },
        { taskId: "f", parentId: null, followsId: "a", hidden: false },
      ],
      series: [],
    },
  },
};
const parent = base.occurrences[0];
let data: Workspace;
let editor: Editor;
const paint = vi.fn();
const commit = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren(
    ...Array.from(template.body.children, (child) => document.importNode(child, true)),
  );
  workspace();
  data = structuredClone(base);
  editor = new Editor(data, paint);
  editor.drafts.commit = commit.mockResolvedValue(data);
  editor.openRecord = vi.fn();
});
afterEach(() => vi.useRealTimers());

/**
 * Return a dialog control by selector.
 * @param selector - CSS selector.
 * @returns Matched control.
 */
function find(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}

/**
 * Change an input and notify previews.
 * @param id - Stable field.
 * @param value - Typed or selected value.
 */
function enter(id: string, value: string): void {
  const field = element<HTMLInputElement>(id);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Read the last reviewed edit. @returns Workflow edit. */
function last() {
  return commit.mock.lastCall![0].edit;
}

it("hides nested work, retains progress and restores open children after parent-only closure", () => {
  expect(visibleChild(data, "b")).toBe(false);
  expect(descendants(data, "a", false).map((t) => t.id)).toEqual(["b", "c"]);
  expect(descendants(data, "a", true).map((t) => t.id)).toEqual(["b", "c", "d"]);
  expect(project(data, "*", start, false, false, true).cards).toBe(4);
  expect(project(data, "*", start, false).cards).toBe(2);
  data.tasks[0].status = "completed";
  data.occurrences[0].status = "completed";
  expect(visibleChild(data, "b")).toBe(true);
  expect(project(data, "*", start, false).days[0].cards).toHaveLength(5);
  expect(project(data, "*", start, false, false).days[0].cards).toHaveLength(3);
  data.workflows = undefined;
  expect(descendants(data, "a", true)).toEqual([]);
  expect(visibleChild(data, "a")).toBe(true);
  mount(editor);
  setStatus(editor, parent, "waiting");
  expect(last()).toMatchObject({ field: "status", value: "waiting" });
});

it("keeps the previous status selected when closing a parent is cancelled", () => {
  editWeek(editor, parent);
  enter("week-status", "completed");
  expect(element<HTMLInputElement>("week-status").value).toBe("todo");
  expect(find("dialog").textContent).toContain("Job b");
  expect(find("dialog").textContent).not.toContain("Job d");
  expect(document.activeElement?.textContent).toBe("Cancel");
  (document.activeElement as HTMLElement).click();
  expect(commit).not.toHaveBeenCalled();
  element("week-delete").click();
  expect(find("dialog").textContent).toContain("Job d");
  element("flow-flowPromote").click();
  expect(last()).toMatchObject({ target: "delete", children: "promote", reviewed: ["b", "c", "d"] });
});

it.each([
  ["completed", "flowCompleteAll", "all"],
  ["completed", "flowCompleteOnly", "parent"],
  ["not_relevant", "flowRetireAll", "all"],
  ["not_relevant", "flowRetireOnly", "parent"],
  ["delete", "flowDeleteAll", "all"],
] as const)("reviews %s using %s", (target, key, children) => {
  review(editor, parent, target);
  element("flow-" + key).click();
  expect(last()).toMatchObject({ target, children, occurrenceId: parent.id });
});

it("requires a separate decision to end repeating descendants", () => {
  data.workflows!.taskflow!.series.push({ ...series, taskId: "b" });
  review(editor, parent, "delete");
  element("flow-flowDeleteAll").click();
  expect(commit).not.toHaveBeenCalled();
  element("flow-flowEndConfirm").click();
  expect(last().endSeries).toEqual(["b"]);
});

it.each([
  ["flowOne", "one"],
  ["flowEnd", "series"],
])("requires a recurring choice %s", (key, scope) => {
  data.workflows!.taskflow!.series.push({ ...series, taskId: "f" });
  review(editor, { ...data.occurrences[4], originalKey: start }, "not_relevant");
  element("flow-" + key).click();
  expect(last()).toMatchObject({ scope, target: "not_relevant", reviewed: [] });
});

it("opens the keyboard command panel, validates multi-day children and resubmits invalid entries", () => {
  const host = element("week-edit");
  bindTaskMenu(editor, host, parent);
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  expect(document.querySelector("dialog")).toBeNull();
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true }));
  expect(document.activeElement?.id).toBe("menu-flow-child");
  expect(host.textContent).toContain("1/3");
  element("menu-flow-child").click();
  expect(element<HTMLInputElement>("flow-plans").value).toBe("31.01.2028");
  enter("flow-title", "  ");
  element("flow-create").click();
  expect(commit).not.toHaveBeenCalled();
  enter("flow-title", "Check type");
  enter("flow-plans", "30.02.2028");
  element("flow-create").click();
  expect(find(".dialog-error").textContent).toBeTruthy();
  enter("flow-plans", "31.01.2028, 02.02.2028");
  enter("flow-due", "04.02.2028");
  enter("flow-priority", "2");
  element("flow-create").click();
  expect(last()).toMatchObject({
    relation: "child",
    priority: 2,
    action: { title: "Check type", planned: [start, "2028-02-02"], due: "2028-02-04" },
  });
});

it("opens the right-click menu and creates an independently scheduled follow-up", () => {
  const host = element("week-edit");
  bindTaskMenu(editor, host, data.occurrences[1]);
  expect(host.textContent).toContain("Subtask of Job a");
  host.dispatchEvent(new MouseEvent("contextmenu"));
  element("menu-flow-follow").click();
  enter("flow-title", "Proof");
  element("flow-create").click();
  expect(last()).toMatchObject({ taskId: "c", relation: "follow", action: { planned: [], due: null } });
});

it("navigates both ways and collapses open children", () => {
  const host = element("week-edit");
  commands(editor, host, parent);
  find(".flow-actions > .link").click();
  expect(editor.openRecord).toHaveBeenCalledWith("action", "f");
  find(".flow-actions details button").click();
  expect(editor.openRecord).toHaveBeenCalledWith("action", "b");
  element("flow-collapse").click();
  expect(last()).toMatchObject({ kind: "visibility", hidden: false });
  host.replaceChildren();
  commands(editor, host, data.occurrences[4]);
  find(".flow-actions > .link").click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("action", "a");
});

it("opens ordinary tasks, requires deletion confirmation and keeps previews read only", () => {
  const host = element("week-edit");
  bindTaskMenu(editor, host, data.occurrences[4]);
  find(".flow-command").click();
  element("menu-flow-open").click();
  expect(editor.calendar.occurrence).toBe("row-f");
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu" }));
  element("menu-flow-delete").click();
  element("week-delete-confirm").click();
  expect(last()).toMatchObject({ target: "delete" });
  data.writable = false;
  host.replaceChildren();
  commands(editor, host, parent);
  bindTaskMenu(editor, host, parent);
  expect(host.querySelector(".flow-command,#flow-child,#flow-collapse")).toBeNull();
});

it("previews month-end, interval errors and weekly selections before committing", () => {
  commands(editor, element("week-edit"), parent);
  element("flow-repeat").click();
  enter("flow-frequency", "monthly");
  expect(find(".flow-preview").textContent).toContain("29.02.2028");
  enter("flow-interval", "0");
  expect(element<HTMLButtonElement>("flow-start-repeat").disabled).toBe(true);
  enter("flow-interval", "2");
  enter("flow-frequency", "weekly");
  find('.flow-days input[value="3"]').click();
  enter("flow-missed", "all");
  enter("flow-stop", "30.01.2028");
  expect(element<HTMLButtonElement>("flow-start-repeat").disabled).toBe(true);
  enter("flow-stop", "31.01.2028");
  expect(element<HTMLButtonElement>("flow-start-repeat").disabled).toBe(true);
  enter("flow-stop", "28.02.2028");
  expect(find(".flow-preview").textContent).toContain("02.02.2028 · 16.02.2028");
  element("flow-start-repeat").click();
  expect(last().rule).toEqual({
    start,
    stop: "2028-02-28",
    interval: 2,
    frequency: "weekly",
    weekdays: [3],
    missed: "all",
  });
});

it("selects exact history rows and changes only the missed-day policy", () => {
  data.workflows!.taskflow!.series.push(series);
  data.occurrences[0].originalKey = start;
  data.occurrences.push({ ...parent, id: "two", originalKey: "2028-02-01" });
  commands(editor, element("week-edit"), parent);
  enter("flow-history", "two");
  expect(editor.calendar.occurrence).toBe("two");
  repeat(editor, parent);
  enter("flow-missed", "all");
  element("flow-policy").click();
  expect(last()).toMatchObject({ kind: "policy", taskId: "a", missed: "all" });
});

it("checks for missed days on mount and local midnight only while the same screen owns the view", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2028, 0, 31, 23, 59, 59));
  const tools = document.createElement("div");
  tools.className = "week-subhead";
  const counts = document.createElement("p");
  counts.className = "week-counts";
  tools.append(counts);
  element("week").append(tools);
  data.workflows!.taskflow!.series.push(
    series,
    { ...series, taskId: "b", ended: true },
    { ...series, taskId: "c", rule: { ...rule, missed: "all" } },
  );
  mount(editor);
  element("flow-show-closed").click();
  expect(editor.calendar.showClosed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).not.toHaveBeenCalled();
  const panel = document.createElement("dialog");
  panel.open = true;
  find("main").append(panel);
  await vi.advanceTimersByTimeAsync(1500);
  expect(commit).not.toHaveBeenCalled();
  panel.remove();
  await vi.advanceTimersByTimeAsync(1000);
  expect(last()).toMatchObject({ kind: "sync", taskId: "c", today: "2028-02-01" });
  workspace();
  await vi.advanceTimersByTimeAsync(86400000);
  expect(commit).toHaveBeenCalledOnce();
});

it("limits background batches and supports a manual continuation after undo", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2028, 6, 1, 12));
  data.workflows!.taskflow!.series.push({ ...series, rule: { ...rule, missed: "all" } });
  mount(editor);
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).toHaveBeenCalledOnce();
  mount(editor);
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).toHaveBeenCalledOnce();
  repeat(editor, parent);
  element("flow-catchup").click();
  expect(commit).toHaveBeenCalledTimes(2);
  expect(last()).toMatchObject({ kind: "sync", taskId: "a", today: "2028-07-01" });
});

it.each([
  ["flowOne", false, null, "todo", false],
  ["flowOne", false, start, "todo", true],
  ["flowOne", true, null, "todo", true],
  ["flowOne", false, start, "completed", false],
  ["flowEnd", false, null, "completed", false],
  ["flowEnd", false, null, "todo", true],
] as const)(
  "limits parent review for %s with ended=%s, stop=%s, history=%s",
  (key, ended, stop, history, removes) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2028-01-31T12:00:00"));
    data.workflows!.taskflow!.series.push({ ...series, ended, rule: { ...rule, stop } });
    if (history === "completed")
      data.occurrences.push({ ...parent, id: "prior", originalKey: "2028-01-30", status: history });
    review(editor, { ...parent, originalKey: start }, "delete");
    element("flow-" + key).click();
    if (removes) {
      expect(commit).not.toHaveBeenCalled();
      expect(find("dialog").textContent).toContain("Job b");
      element("flow-flowPromote").click();
      expect(last()).toMatchObject({ children: "promote", reviewed: ["b", "c", "d"] });
    } else {
      expect(find("dialog")).toBeNull();
      expect(last()).toMatchObject({ target: "delete", occurrenceId: parent.id, reviewed: [] });
      expect(last().children).toBeUndefined();
    }
  },
);
