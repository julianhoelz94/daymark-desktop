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
  expect(find(".week-number").textContent).toBe("Week 51/December 2026");
  expect(find("#week-heading span").textContent).toBe("14–20 December");
  expect(find(".week-selected").dataset.day).toBe("2026-12-18");
  find(".week-select").click();
  expect(editor.calendar.anchor).toBe("2026-12-14");
  expect(document.activeElement).toBe(find(".week-selected .week-select"));
  expect(element<HTMLInputElement>("week-jump").value).toBe("14.12.2026");
  editor.calendar.anchor = "2027-01-01";
  paint();
  expect(find(".week-number").textContent).toBe("Week 53/December 2026");
  expect(find("#week-heading span").textContent).toBe("28 Dec–3 Jan");
  element("week-next").click();
  expect(find(".week-number").textContent).toBe("Week 1/January 2027");
  expect(find(".week-dayname").textContent).toBe("Mon");
  expect(find(".week-numeral").textContent).toBe("4");
});

it("filters by topic and restores all work without switching tabs or writing", () => {
  find(".week-topics button").click();
  expect(editor.topic).toBe("a");
  expect(find(".week-topics button").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".week-unassigned button")).toBeNull();
  find(".week-topics button").click();
  expect(editor.topic).toBe("*");
  expect(find(".week-unassigned button").textContent).toContain("Send files");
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
