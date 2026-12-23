/** @file Exercise the mounted weekly selection controls against disposable snapshots. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { mount } from "../native-ui/planner";
import { week } from "../native-ui/week";
import { undo } from "../native-ui/timeline";

vi.mock("../native-ui/timeline", () => ({ undo: vi.fn() }));

const source = readFileSync("native-ui/index.html", "utf8");
const first = "2026-12-28";
const second = "2026-12-29";
const friday = "2027-01-01";
const weekend = "2027-01-02";
const next = "2027-01-04";
const invoke = vi.fn();

const original: Workspace = {
  repositoryId: "studio",
  fileName: "Studio.daymark",
  schemaVersion: 4,
  revision: 8,
  writable: true,
  topicIds: ["topic"],
  topics: [{ id: "topic", title: "Studio" }],
  meetings: [],
  points: [],
  replies: [],
  links: [],
  tasks: [
    { topicId: "topic", id: "a", title: "Proof", status: "todo" },
    { topicId: "topic", id: "b", title: "Proof", status: "waiting" },
  ],
  occurrences: [
    { id: "one", taskId: "a", planned: [first, second], due: second },
    { id: "two", taskId: "b", planned: [friday], due: first },
  ],
  workflows: { planner: { limit: 500 } },
};
let editor: Editor;

/**
 * Render one fresh native weekly view and attach the real feature controls.
 * @param focus - Requested keyboard destination.
 */
function paint(focus?: string): void {
  workspace();
  const fallback = week(editor);
  mount(editor);
  element(focus ?? fallback).focus();
}

/**
 * Find one control on a known date.
 * @param day - ISO date.
 * @param selector - Card or action.
 * @returns Mounted control.
 */
function on(day: string, selector = ".planner-select"): HTMLElement {
  return document.querySelector<HTMLElement>('.week-column[data-day="' + day + '"] ' + selector)!;
}

/**
 * Dispatch a native drag or pointer event with the supplied screen position.
 * @param node - Source element.
 * @param name - Browser event.
 * @param options - Event modifiers and coordinates.
 * @returns Whether the element accepted its default action.
 */
function fire(node: HTMLElement, name: string, options: MouseEventInit = {}): boolean {
  return node.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, ...options }));
}

/** Read the first locally issued mutation. @returns Fields delivered to the Rust host. */
async function sent() {
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  return invoke.mock.calls[0][1].request.command;
}

beforeEach(() => {
  vi.clearAllMocks();
  const doc = new DOMParser().parseFromString(source, "text/html");
  document.body.replaceChildren(...Array.from(doc.body.children, (n) => document.importNode(n, true)));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  editor = new Editor(structuredClone(original), paint);
  editor.calendar.anchor = first;
  editor.show("week");
  invoke.mockResolvedValue({ ...structuredClone(original), revision: 9 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("selects overlaps in either direction, extends the rectangle, ignores inline controls and cancels", () => {
  const grid = element("week-grid");
  const cards = document.querySelectorAll<HTMLElement>(".week-card[draggable=true]");
  cards.forEach((card, i) => (card.getBoundingClientRect = () => new DOMRect(10 + i * 100, 10, 80, 40)));
  expect(on(first, "[data-role=due] .planner-select")).toBeNull();
  fire(on(first, ".week-pick"), "pointerdown");
  fire(grid, "pointermove", { clientX: 200, clientY: 100 });
  expect(document.querySelector(".planner-box")).toBeNull();
  fire(grid, "pointerdown", { clientX: 150, clientY: 80 });
  fire(grid, "pointermove", { clientX: 70, clientY: 35 });
  expect(document.querySelectorAll(".planner-selected")).toHaveLength(2);
  expect(document.querySelector(".planner-tools strong")!.textContent).toBe("2 selected");
  fire(grid, "pointerup");
  fire(grid, "pointerdown", { shiftKey: true, clientX: 205, clientY: 5 });
  fire(grid, "pointermove", { clientX: 350, clientY: 50 });
  expect(document.querySelectorAll(".planner-selected")).toHaveLength(3);
  fire(grid, "pointercancel");
  expect(document.querySelectorAll(".planner-selected")).toHaveLength(2);
  element("planner-clear").click();
  expect(document.querySelector(".planner-selected")).toBeNull();
  expect(document.activeElement).toBe(grid);
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps all plans during repeated hover, previews visible workdays only and cancels on Escape", () => {
  vi.useFakeTimers();
  element("week-workdays").click();
  const arrow = element("week-next");
  fire(arrow, "dragover");
  fire(on(first, ".week-pick"), "dragstart");
  expect(document.querySelector(".planner-selected")).toBeNull();
  on(first).click();
  on(second).click();
  on(second).click();
  on(friday).click();
  fire(on(first, ".week-card"), "dragstart");
  fire(arrow, "dragover");
  fire(arrow, "dragover");
  expect(document.querySelector(".planner-target")).toBeNull();
  vi.advanceTimersByTime(250);
  expect(document.querySelectorAll(".planner-target")).toHaveLength(5);
  expect(document.querySelector(".planner-target")!.textContent).toBe("04.01.2027");
  fire(arrow, "dragleave");
  const previous = element("week-previous");
  fire(previous, "dragover");
  vi.advanceTimersByTime(60);
  fire(previous, "dragleave");
  vi.advanceTimersByTime(250);
  expect(document.querySelector(".planner-target")!.textContent).toBe("04.01.2027");
  fire(previous, "dragover");
  vi.advanceTimersByTime(250);
  expect(document.querySelector(".planner-target")!.textContent).toBe("28.12.2026");
  expect(document.querySelectorAll(".planner-selected")).toHaveLength(2);
  on(first).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector(".planner-target, .planner-selected")).toBeNull();
  fire(on(second, ".week-card"), "drop");
  expect(invoke).not.toHaveBeenCalled();
});

it("drops three plans across the year in one request, collapsing only the repeated occurrence", async () => {
  vi.useFakeTimers();
  for (const day of [first, second, friday]) on(day).click();
  fire(on(first, ".week-card"), "dragstart");
  fire(element("week-next"), "dragover");
  vi.advanceTimersByTime(250);
  vi.useRealTimers();
  const target = on(first, ".planner-target");
  fire(target, "dragover");
  expect(element("status").textContent).toContain("04.01.2027");
  fire(target, "dragleave");
  fire(target, "drop");
  const batch = await sent();
  expect(batch).toMatchObject({
    kind: "workflow",
    feature: "planner",
    expectedRevision: 8,
    edit: {
      kind: "move",
      destinations: [
        { taskId: "a", occurrenceId: "one", from: first, to: next },
        { taskId: "a", occurrenceId: "one", from: second, to: next },
        { taskId: "b", occurrenceId: "two", from: friday, to: next },
      ],
    },
  });
  expect(element("status").textContent).toContain("appear once");
  expect(editor.calendar.anchor).toBe(next);
});

it("advances individual plans including a Friday to Monday without merging distinct days", async () => {
  for (const day of [first, second, friday]) on(day).click();
  element("planner-workday").click();
  expect((await sent()).edit.destinations.map((row: { to: string }) => row.to)).toEqual([
    second,
    "2026-12-30",
    next,
  ]);
  expect(element("status").textContent).toContain("Moved 3");
});

it("reveals a hidden Saturday when shifting a single plan by one calendar day", async () => {
  element("week-workdays").click();
  on(friday).click();
  element("planner-day").click();
  expect((await sent()).edit.destinations[0].to).toBe(weekend);
  expect(editor.calendar.workdays).toBe(false);
});

it("checks batch limits and rejects a date beyond the supported calendar before sending", () => {
  editor.drafts.data.workflows!.planner!.limit = 1;
  on(first).click();
  on(second).click();
  element("planner-day").click();
  expect(element("status").textContent).toContain("up to 1");
  const end = "9999-12-31";
  editor.calendar.anchor = end;
  editor.drafts.data.occurrences[0].planned = [end];
  paint();
  on(end).click();
  element("planner-day").click();
  expect(element("status").textContent).toContain("outside the calendar");
  expect(invoke).not.toHaveBeenCalled();
});

it("gives a keyboard-accessible common destination with invalid-date review and merge feedback", async () => {
  on(first).click();
  const date = element<HTMLInputElement>("planner-date");
  date.value = "31.02.2027";
  element("planner-date-save").click();
  expect(document.activeElement).toBe(date);
  date.value = "29.12.2026";
  element("planner-date-save").click();
  expect((await sent()).edit.destinations[0].to).toBe(second);
  expect(element("status").textContent).toContain("Already planned");
});

it("does not accept an unrelated drag, a same-day drop or a selection invalidated mid-drag", () => {
  const card = on(first, ".week-card");
  const monday = element("week-next-monday");
  expect(fire(monday, "dragover")).toBe(true);
  fire(card, "dragstart");
  fire(card, "drop");
  fire(card, "dragstart");
  editor.drafts.data.revision++;
  fire(monday, "drop");
  expect(element("status").textContent).toContain("another window");
  expect(invoke).not.toHaveBeenCalled();
});

it("routes a local undo to its own revision even if another window moved a later plan", async () => {
  on(first, ".week-pick").click();
  element<HTMLInputElement>("week-card-date").value = "30.12.2026";
  element("week-card-date-save").click();
  expect((await sent()).edit.kind).toBe("move");
  const events = [11, 10, 9].map((revision) => ({
    revision,
    action: "planner.move",
    undone: revision === 11,
  }));
  Object.assign(editor.drafts.data.workflows!, { timeline: { events } });
  paint();
  element("week-grid").dispatchEvent(
    new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }),
  );
  expect(undo).toHaveBeenCalledWith(editor, 9);
  const other = new Editor(editor.drafts.data, paint);
  other.view = "week";
  workspace();
  week(other);
  mount(other);
  element("week-undo").click();
  expect(undo).toHaveBeenCalledWith(other, 10);
});

it("prevents a native ancestor drag from an inline button and cancels previews outside the valid year", () => {
  vi.useFakeTimers();
  const end = "9999-12-24";
  editor.calendar.anchor = end;
  editor.drafts.data.occurrences[0].planned = [end];
  paint();
  const card = on(end, ".week-card");
  fire(on(end, ".planner-select"), "pointerdown");
  expect(fire(card, "dragstart")).toBe(false);
  fire(card, "pointerdown");
  const setData = vi.fn();
  const drag = Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer: { setData } });
  card.dispatchEvent(drag);
  expect(setData).toHaveBeenCalledWith("text/plain", "daymark-plan");
  const arrow = element("week-next");
  fire(arrow, "dragover");
  vi.advanceTimersByTime(250);
  expect(document.querySelectorAll(".planner-target[data-day]")).toHaveLength(5);
  fire(arrow, "dragleave");
  fire(arrow, "dragover");
  vi.advanceTimersByTime(250);
  fire(card, "dragend");
  expect(document.querySelector(".planner-selected,.planner-target")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("does not offer a shortcut to reverse a move made on another installation", () => {
  editor.drafts.data.workflows!.timeline = {
    device: "local",
    days: 30,
    bin: [],
    completed: {},
    events: [
      {
        revision: 8,
        time: 0,
        target: "one",
        device: "other",
        change: "saved",
        action: "planner.move",
        undone: false,
      },
    ],
  };
  paint();
  expect(element("week-undo")).toBeNull();
});

it("retains a month selection only at the exact occurrence and day", () => {
  editor.calendar.occurrence = "two";
  paint();
  const current = document.querySelectorAll<HTMLElement>(".week-card[data-current=true]");
  expect(current).toHaveLength(1);
  expect(current[0].dataset.occurrence).toBe("two");
  expect(current[0].dataset.day).toBe(first);
});
