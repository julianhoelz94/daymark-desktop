/** @file Exercise the real topic controls with synthetic committed workspace responses. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { mountPicker } from "../native-ui/picker";
import { element } from "../native-ui/elements";

const invoke = vi.fn();
const group = { id: "fern", title: "Fern", color: "#125c3c", archived: false };
const other = { ...group, id: "cloud", title: "Cloud" };
const first = { id: "one", topicId: "fern", title: "Notes" };
const data: Workspace = {
  fileName: "topics",
  repositoryId: "tree",
  schemaVersion: 3,
  revision: 0,
  writable: true,
  topics: [group, other],
  topicIds: ["fern", "cloud"],
  meetings: [first],
  points: [],
  replies: [],
  tasks: [],
  links: [],
  occurrences: [],
};
const doc = new DOMParser().parseFromString(readFileSync("native-ui/index.html", "utf8"), "text/html");
beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.replaceChildren(
    ...Array.from(doc.body.children, (child) => document.importNode(child, true)),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** Wait for the UI's serialized command queue. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

/** Rebuild the desktop on a fresh synthetic snapshot. @param extra - Overrides specific to the case. */
async function open(extra: Partial<Workspace> = {}): Promise<void> {
  invoke.mockResolvedValueOnce({ ...data, ...extra });
  mountPicker();
  await settle();
}

/** Type or change an option in the current document. @param id - Field. @param value - Stored identity or text. */
function edit(id: string, value: string): void {
  const input = element<HTMLInputElement>(id);
  input.value = value;
  for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Reply to a single direct button action. @param id - Button identity. @param topics - Updated list. */
async function activate(id: string, topics: Workspace["topics"]): Promise<void> {
  invoke.mockResolvedValueOnce({ ...data, topics });
  element(id).click();
  await settle();
}
it("keeps the active record across name, color, order, archive and restore changes", async () => {
  await open();
  expect(element<HTMLButtonElement>("topic-up").disabled).toBe(true);
  edit("topic-name", "Cloud");
  invoke.mockRejectedValueOnce("duplicate_topic");
  element("topic-save").click();
  await settle();
  expect(element("status").textContent).toContain("in use");
  expect(element<HTMLInputElement>("topic-name").value).toBe("Cloud");
  const changed = { ...group, title: "Grove" };
  edit("topic-name", "Grove");
  await activate("topic-save", [changed, other]);
  expect(element("topics").textContent).toContain("Grove");
  invoke.mockResolvedValueOnce({ ...data, topics: [{ ...changed, color: "#123456" }, other] });
  edit("topic-color", "#123456");
  await settle();
  expect(invoke.mock.lastCall![1].request.command.edit).toEqual({
    topicId: group.id,
    field: "color",
    value: "#123456",
  });
  await activate("topic-down", [other, changed]);
  expect(element<HTMLButtonElement>("topic-down").disabled).toBe(true);
  await activate("topic-up", [changed, other]);
  await activate("topic-archive", [{ ...changed, archived: true }, other]);
  expect(element("new-task").hidden).toBe(true);
  expect(element("meeting-name").dataset.id).toBe("one");
  expect(element("topic-archived").hidden).toBe(false);
  await activate("topic-archive", [changed, other]);
  expect(element("new-task").hidden).toBe(false);
});
it("keeps an explicitly chosen destination for each combined-view draft and excludes archives", async () => {
  await open({ topics: [group, other, { id: "old", title: "Old", archived: true }] });
  edit("topics", "*");
  expect(element("meetings").querySelector("span")!.textContent).toBe("Fern");
  element("new-meeting").click();
  edit("meeting-destination", other.id);
  edit("meeting", "Draft");
  // Escape deliberately keeps this as an unsubmitted draft before changing filters.
  element("meeting").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  edit("topics", group.id);
  edit("topics", "*");
  element("new-meeting").click();
  expect(element<HTMLSelectElement>("meeting-destination").value).toBe(other.id);
  expect(element<HTMLInputElement>("meeting").value).toBe("Draft");
  element("new-task").click();
  expect(element<HTMLSelectElement>("task-destination").options.length).toBe(2);
  edit("task-destination", other.id);
  edit("task", "Planned");
  invoke.mockResolvedValueOnce({
    ...data,
    tasks: [{ ...first, topicId: other.id, status: "todo" }],
    occurrences: [{ id: "o", taskId: first.id, planned: [], due: null }],
  });
  element("save-action").click();
  await settle();
  expect(invoke.mock.lastCall![1].request.command.topicId).toBe(other.id);
  expect(element("action-name").dataset.id).toBe(first.id);
});
it("paginates without hiding an exact record and never offers creation with no active topic", async () => {
  const meetings = Array.from({ length: 51 }, (_, i) => ({ ...first, id: String(i) }));
  await open({ meetings, topics: [{ ...group, archived: true }] });
  expect(element("new-meeting").hidden).toBe(true);
  element("meetings").querySelector<HTMLButtonElement>("button:last-child")!.click();
  element("meetings").querySelector<HTMLButtonElement>('[data-id="50"]')!.click();
  expect(element("meeting-name").dataset.id).toBe("50");
  edit("topics", "*");
  expect(element("meetings").childElementCount).toBe(0);
  expect(element("empty-title").textContent).toBeTruthy();
});

it("filters an open week without changing its anchor or leaving the planner", async () => {
  await open();
  const topics = element("topic-list").querySelectorAll("button");
  expect(topics).toHaveLength(2);
  expect(topics[0].getAttribute("aria-current")).toBe("true");
  topics[1].click();
  expect(element<HTMLSelectElement>("topics").value).toBe(other.id);
  element("week-open").click();
  element("week-next").click();
  const date = element<HTMLInputElement>("week-jump").value;
  element("topic-list").querySelector("button")!.click();
  expect(element<HTMLInputElement>("week-jump").value).toBe(date);
  expect(element("week-open").getAttribute("aria-current")).toBe("page");
  edit("topics", "*");
  expect(element("week").hidden).toBe(false);
  element("week-back").click();
  expect(element("detail").hidden).toBe(false);
  expect(element("meeting-name").dataset.id).toBe("one");
});

it("expands topic creation and keeps the local draft after a redraw", async () => {
  await open();
  expect(element("topic-form").hidden).toBe(true);
  element("topic-new").click();
  expect(document.activeElement).toBe(element("topic"));
  edit("topic", "Prototype");
  element("topic-new").click();
  expect(element("topic-new").getAttribute("aria-expanded")).toBe("false");
  element("new-meeting").click();
  expect(element("topic-form").hidden).toBe(false);
  expect(element<HTMLInputElement>("topic").value).toBe("Prototype");
});

it("uses quick find to reveal the sidebar without replacing the open week", async () => {
  await open();
  element("toggle-sidebar").click();
  element("week-open").click();
  expect(element("sidebar").hidden).toBe(true);
  const target = element("week-heading");
  /**
   * Send a shortcut to the board.
   * @param key - Pressed letter.
   * @param options - Modifier keys.
   * @returns Whether the browser may still handle it.
   */
  const press = (key: string, options: KeyboardEventInit) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
    );
  expect(press("k", { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(press("k", { ctrlKey: true, altKey: true })).toBe(true);
  expect(press("x", { ctrlKey: true })).toBe(true);
  expect(press("k", {})).toBe(true);
  expect(element("sidebar").hidden).toBe(true);
  expect(press("K", { ctrlKey: true })).toBe(false);
  expect(document.activeElement).toBe(element("command-query"));
  expect(element("sidebar").hidden).toBe(true);
  edit("command-query", "Find in the sidebar");
  element("command-query").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(element("toggle-sidebar").getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(element("search-query"));
  element("toggle-sidebar").click();
  expect(press("k", { metaKey: true })).toBe(false);
  expect(document.activeElement).toBe(element("command-query"));
  element("command-query").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(element("sidebar").hidden).toBe(true);
  expect(target.isConnected).toBe(true);
});

it("explains equal names without copying a display ID into the saved title", async () => {
  const match = { ...group, title: "d3d072bf · Fern", originalTitle: "Fern" };
  const sibling = { ...other, title: "02308eeb · fern", originalTitle: "fern" };
  await open({ topics: [match, sibling] });
  expect(element("topics").textContent).toContain(match.title);
  expect(element("topic-collision").hidden).toBe(false);
  expect(element("topic-collision").textContent).toContain("Short IDs");
  expect(element<HTMLInputElement>("topic-name").value).toBe("Fern");
  edit("topic-name", "Garden");
  await activate("topic-save", [
    { ...group, title: "Garden" },
    { ...other, title: "fern" },
  ]);
  expect(invoke.mock.lastCall![1].request.command.edit).toEqual({
    topicId: group.id,
    field: "title",
    value: "Garden",
  });
  expect(element("topic-collision").hidden).toBe(true);
  expect(element("topics").textContent).not.toContain("02308eeb");
});
