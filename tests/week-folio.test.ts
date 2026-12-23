/** @file Exercise the desktop weekly spread with disposable tasks and explicit command receipts. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { week } from "../native-ui/week";

const source = readFileSync("native-ui/index.html", "utf8");
const invoke = vi.fn();
const board: Workspace = {
  repositoryId: "magazine",
  fileName: "Studio.daymark",
  schemaVersion: 3,
  revision: 3,
  writable: true,
  topicIds: ["a", "b"],
  topics: [
    { id: "a", title: "Coastlines", color: "#376F9B" },
    { id: "b", title: "Sable Press", color: "#B35261" },
  ],
  meetings: [{ id: "review", title: "Cover", topicId: "a" }],
  points: [{ id: "cover", text: "Photo?", meetingId: "review" }],
  replies: [{ id: "harbour", text: "Harbour", pointId: "cover" }],
  tasks: [
    { id: "type", title: "Set type", topicId: "a", status: "todo" },
    { id: "print", title: "Send files to printer", topicId: "b", status: "todo" },
  ],
  occurrences: [
    { id: "proof", taskId: "type", planned: ["2026-12-14"], due: "2026-12-16" },
    { id: "press", taskId: "print", planned: [], due: null },
  ],
  links: [{ kind: "action", taskId: "type", meetingId: "review", pointId: "cover", replyId: "harbour" }],
};
let editor: Editor;

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const template = new DOMParser().parseFromString(source, "text/html");
  document.body.replaceChildren(
    ...Array.from(template.body.children, (n) => document.importNode(n, true)),
  );
  editor = new Editor(structuredClone(board), paint);
  editor.topic = "*";
  editor.calendar = { anchor: "2026-12-18", workdays: false };
  editor.show("week");
});

afterEach(() => vi.unstubAllGlobals());

/** Render the current board or the standalone task form with native draft binding.
 * @param focus - Requested keyboard destination.
 */
function paint(focus?: string): void {
  workspace();
  const fallback = editor.view === "week" ? week(editor) : editor.taskForm();
  element(focus ?? fallback).focus();
}

/**
 * Select a single visible action in the current document.
 * @param selector - Stable calendar control.
 * @returns First matching node.
 */
function find(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}

it("presents a compact range and ISO week number across month and year boundaries", () => {
  expect(find(".week-number").textContent).toBe("Week 51·2026");
  expect(find("#week-heading span").textContent).toBe("14–20 December");
  expect(find(".week-selected").dataset.day).toBe("2026-12-18");
  find(".week-select").click();
  expect(editor.calendar.anchor).toBe("2026-12-14");
  expect(document.activeElement).toBe(find(".week-selected .week-select"));
  expect(element<HTMLInputElement>("week-jump").value).toBe("14.12.2026");
  editor.calendar.anchor = "2027-01-01";
  paint();
  expect(find(".week-number").textContent).toBe("Week 53·2026");
  expect(find("#week-heading span").textContent).toBe("28 Dec–3 Jan");
  element("week-next").click();
  expect(find(".week-number").textContent).toBe("Week 1·2027");
  expect(find(".week-dayname").textContent).toBe("Mon");
  expect(find(".week-numeral").textContent).toBe("4");
});

it("filters by topic and restores all work without switching tabs or writing", () => {
  find("#week-filters").click();
  find(".week-topics button").click();
  expect(editor.topic).toBe("a");
  expect(document.activeElement).toBe(find("#week-filters"));
  expect(find("#week-filters").textContent).toContain("Coastlines");
  expect(find(".week-topics button").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".week-unassigned button")).toBeNull();
  find("#week-filters").click();
  find(".week-topics button").click();
  expect(editor.topic).toBe("*");
  expect(find(".week-unassigned button").textContent).toContain("Send files");
  expect(invoke).not.toHaveBeenCalled();
});

it("closes filters on Escape or an outside press without changing the displayed week", () => {
  const trigger = find("#week-filters");
  const menu = find(".week-options") as HTMLDetailsElement;
  trigger.click();
  const option = find("#week-workdays");
  option.focus();
  option.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  expect(menu.open).toBe(true);
  option.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(menu.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  trigger.click();
  find(".week-grid").dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(menu.open).toBe(false);
  expect(editor.calendar.anchor).toBe("2026-12-18");
});

it("offers full dates and meeting actions through both context click and Task info", () => {
  editor.drafts.data.workflows = { planner: { limit: 500 } };
  editor.drafts.data.meetings[0].day = "2026-12-18";
  paint();
  const jump = find(".week-card .planner-link");
  expect(jump.getAttribute("aria-label")).toBe("Action item · 18.12.2026 · Cover");
  expect(jump.querySelector("svg")).not.toBeNull();
  expect(document.querySelector(".week-card .planner-reference .symbol")).toBeNull();
  find(".week-title").dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 80, clientY: 100 }),
  );
  const panel = find(".week-context") as HTMLDialogElement;
  expect(panel.style.left).toBe("80px");
  expect(panel.textContent).toContain("Planned for 14.12.2026");
  expect(panel.textContent).toContain("Due 16.12.2026");
  expect(find(".week-info .planner-link").textContent).toBe(jump.title);
  expect(find(".week-info .symbol").title).toBe("Remove from meeting");
  panel.dispatchEvent(new MouseEvent("click", { clientX: 10, clientY: 20 }));
  expect(panel.open && panel.isConnected).toBe(false);
  find(".week-card-controls summary").click();
  find(".week-card-controls .flow-command").click();
  expect(find(".week-info .planner-link").title).toBe(jump.title);
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps renamed references readable from a Week card through unlink review", () => {
  const data = editor.drafts.data;
  data.workflows = { planner: { limit: 500 } };
  data.tasks[0].title = "Check @[Old](daymark://magazine/meeting/review)";
  data.meetings[0].title = "Final proof";
  paint();
  const label = "Check @Final proof";
  expect(find(".week-title").textContent).toBe(label);
  find(".week-title").dispatchEvent(
    new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
  );
  expect(find(".week-context").getAttribute("aria-label")).toBe(label);
  find(".week-info .symbol").click();
  expect(find('dialog[aria-label="Remove from meeting"] strong').textContent).toBe(label);
  expect(invoke).not.toHaveBeenCalled();
});

it("bounds the filter for many topics while preserving names and selection", () => {
  for (const id of ["one", "two", "three"]) editor.drafts.data.topics.push({ id, title: "April" });
  paint();
  const picker = find(".week-topics select") as HTMLSelectElement;
  picker.value = "three";
  picker.dispatchEvent(new Event("change"));
  expect(editor.topic).toBe("three");
  expect(find(".week-counts").textContent).toContain("April");
  expect(document.querySelector(".week-card")).toBeNull();
});

it("prefills a plan only for a new draft and preserves both the chosen day and typed title", () => {
  find(".week-column .week-new").click();
  expect(document.activeElement!.id).toBe("task");
  expect(element<HTMLInputElement>("plan").value).toBe("14.12.2026");
  const task = element<HTMLInputElement>("task");
  task.value = "A draft";
  task.dispatchEvent(new Event("input", { bubbles: true }));
  editor.show("week");
  const next = find(".week-column:nth-child(2) .week-new");
  expect(next.title).toBe("Resume task draft");
  next.click();
  expect(element<HTMLInputElement>("plan").value).toBe("14.12.2026");
  expect(element<HTMLInputElement>("task").value).toBe("A draft");
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps an undated draft undated when reopened from a day and never writes a preview", () => {
  find(".week-loose .week-new").click();
  const task = element<HTMLInputElement>("task");
  task.value = "No plan";
  task.dispatchEvent(new Event("input", { bubbles: true }));
  editor.show("week");
  find(".week-column .week-new").click();
  expect(element<HTMLInputElement>("plan").value).toBe("");
  editor.drafts.data.writable = false;
  editor.show("week");
  expect(document.querySelector(".week-new, .week-complete")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("changes the exact occurrence from either card and follows its original reply", async () => {
  const completed = structuredClone(board);
  completed.occurrences[0].status = "completed";
  invoke.mockResolvedValueOnce(completed).mockResolvedValueOnce(board);
  find('[data-role="due"] .week-complete').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(invoke.mock.lastCall![1].request.command.edit).toEqual({
    field: "status",
    taskId: "type",
    occurrenceId: "proof",
    value: "completed",
  });
  expect(document.querySelectorAll('.week-complete[aria-pressed="true"]')).toHaveLength(2);
  expect(document.activeElement).toBe(find('[data-role="due"] .week-complete'));
  find('[data-role="plan"] .week-complete').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(invoke.mock.lastCall![1].request.command.edit.value).toBe("todo");
  editor.openRecord = vi.fn();
  find(".week-card-controls > button[title^='Action item']").click();
  expect(editor.openRecord).toHaveBeenCalledWith("meeting", "review", "saved-reply");
});

it("shows the selected date and a live range when the grid can only fit four days", () => {
  let resize: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** Register a controlled resize callback. @param callback - Grid remeasurement. */
      constructor(callback: () => void) {
        resize = callback;
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  paint();
  const grid = element("week-grid");
  let width = 656;
  Object.defineProperty(grid, "clientWidth", { get: () => width });
  vi.spyOn(find(".week-column"), "getBoundingClientRect").mockReturnValue({ width: 164 } as DOMRect);
  resize!();
  expect(grid.scrollLeft).toBe(328);
  expect(find("#week-range").textContent).toBe("Wed 16 – Sat 19");
  expect(find("#week-range").title).toBe("16.12.2026 – 19.12.2026");
  find("#week-later").click();
  expect(find("#week-range").textContent).toBe("Thu 17 – Sun 20");
  expect(element<HTMLButtonElement>("week-later").disabled).toBe(true);
  grid.scrollLeft = 492;
  find("#week-earlier").click();
  expect(find("#week-range").textContent).toBe("Mon 14 – Thu 17");
  grid.scrollLeft = 164;
  grid.dispatchEvent(new Event("scroll"));
  expect(find("#week-range").textContent).toBe("Tue 15 – Fri 18");
  resize!();
  expect(grid.scrollLeft).toBe(164);
  width = 164;
  resize!();
  expect(find("#week-range").textContent).toBe("Fri 18");
  width = 1148;
  resize!();
  expect(find(".week-scroll").hidden).toBe(true);
  grid.remove();
  resize!();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps Friday on screen for a weekend anchor hidden by the workday filter", () => {
  editor.calendar.anchor = "2026-12-20";
  editor.calendar.workdays = true;
  paint();
  const grid = element("week-grid");
  Object.defineProperty(grid, "clientWidth", { value: 328 });
  vi.spyOn(find(".week-column"), "getBoundingClientRect").mockReturnValue({ width: 164 } as DOMRect);
  grid.dispatchEvent(new Event("scroll"));
  expect(find("#week-range").textContent).toBe("Thu 17 – Fri 18");
  expect(editor.calendar.anchor).toBe("2026-12-20");
});

it("exposes the Monday hint only for a valid drag and describes the unchanged deadline", () => {
  const target = find("#week-next-monday");
  const source = find('[data-role="plan"]');
  const due = find('[data-role="due"]');
  expect(target.getAttribute("aria-hidden")).toBe("true");
  due.dispatchEvent(new Event("dragstart", { bubbles: true }));
  expect(target.classList.contains("week-drag-active")).toBe(false);
  source.dispatchEvent(new Event("dragstart", { bubbles: true }));
  expect(target.classList.contains("week-drag-active")).toBe(true);
  source.dispatchEvent(new Event("dragend", { bubbles: true }));
  expect(target.classList.contains("week-drag-active")).toBe(false);
  expect(find(".week-deadline").getAttribute("datetime")).toBe("2026-12-16");
  expect(find(".week-due").title).toBe("Due 16.12.2026");
  expect(find(".week-pick").getAttribute("aria-label")).toContain("Deadline stays 16.12.2026");
  find(".week-pick").click();
  expect(find(".week-panel").textContent).toContain("Deadline stays 16.12.2026");
  expect(invoke).not.toHaveBeenCalled();
});

it("keyboard scheduling sends only a plan move and preserves the deadline on a combined card", async () => {
  editor.drafts.data.workflows = { planner: { limit: 2 } };
  paint();
  find('[data-role="plan"] .week-pick').click();
  const input = element<HTMLInputElement>("week-card-date");
  input.value = "16.12.2026";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const result = structuredClone(editor.drafts.data);
  result.revision += 1;
  result.occurrences[0].planned = ["2026-12-16"];
  invoke.mockResolvedValueOnce(result);
  element("week-card-date-save").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(invoke.mock.lastCall![1].request.command.edit).toEqual({
    kind: "move",
    destinations: [{ taskId: "type", occurrenceId: "proof", from: "2026-12-14", to: "2026-12-16" }],
  });
  expect(find('[data-role="both"]').dataset.day).toBe("2026-12-16");
  expect(editor.calendar.anchor).toBe("2026-12-16");
  expect(editor.drafts.data.occurrences[0].due).toBe("2026-12-16");
});

it("keeps the date editor on demand and adds a task to the selected day", () => {
  const range = find("#week-choose");
  expect(find("#week-jump-form").hidden).toBe(true);
  range.click();
  expect(range.getAttribute("aria-expanded")).toBe("true");
  const input = element<HTMLInputElement>("week-jump");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(find("#week-jump-form").hidden).toBe(false);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(range);
  expect(find("#week-jump-form").hidden).toBe(true);
  find(".week-select").click();
  find(".week-steps .week-new").click();
  expect(element<HTMLInputElement>("plan").value).toBe("14.12.2026");
});

it("shortens single plan dates but keeps different years explicit", () => {
  expect(find(".week-plans").textContent).toBe("Planned for Dec 14");
  expect(find(".week-plans").title).toBe("14.12.2026");
  editor.drafts.data.occurrences[0].planned = ["2025-12-14"];
  paint();
  expect(find(".week-plans").textContent).toBe("Planned for 14.12.2025");
});
