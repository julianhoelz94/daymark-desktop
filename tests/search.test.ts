/** @file Exercise offline search through the desktop template using only synthetic rows. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import type { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { search } from "../native-ui/search";

const page = new DOMParser().parseFromString(readFileSync("native-ui/index.html", "utf8"), "text/html");
const fixture: Workspace = {
  repositoryId: "coast",
  fileName: "Wave.daymark",
  writable: true,
  revision: 1,
  schemaVersion: 3,
  topics: [
    { id: "north", title: "Lübeck" },
    { id: "south", title: "Basel", archived: true },
  ],
  topicIds: ["north", "south"],
  meetings: [
    { id: "z", topicId: "north", title: "Studio", day: "2032-03-04", note: "Café", decision: "A + B" },
    { id: "a", topicId: "south", title: "Studio" },
  ],
  points: [{ id: "p", meetingId: "z", text: "A new point · Лист" }],
  replies: [{ id: "r", pointId: "p", text: "<img> Straße #54.2!" }],
  tasks: [
    { id: "b", topicId: "north", title: "Studio", status: "todo" },
    { id: "c", topicId: "north", title: "Studio 2", status: "todo" },
    { id: "d", topicId: "north", title: "Open studio", status: "todo" },
  ],
  occurrences: [
    { id: "x", taskId: "c", planned: ["2032-03-05"], due: null },
    { id: "y", taskId: "b", planned: [], due: "2032-03-06" },
    { id: "y2", taskId: "b", planned: ["2032-03-07"], due: null },
  ],
  links: [],
};

beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren(
    ...Array.from(page.body.children, (child) => document.importNode(child, true)),
  );
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Mount a fresh panel in one editor, including redraws after a committed change.
 * @param data - Replacement source of truth.
 * @param editor - Isolated host or previous session.
 * @returns Editor with spies for the two navigation hooks.
 */
function draw(data = fixture, editor = { drafts: { data }, openRecord: vi.fn(), chooseTopic: vi.fn() }) {
  workspace();
  editor.drafts.data = data;
  search(editor as unknown as Editor);
  return editor;
}

/**
 * Enter a query and read the matching controls in display order.
 * @param query - User text.
 * @returns Visible results bound to record IDs.
 */
function enter(query: string) {
  const box = element<HTMLInputElement>("search-query");
  box.value = query;
  box.dispatchEvent(new Event("input"));
  return Array.from(element("search-results").querySelectorAll("button"));
}

/**
 * Send a keyboard event to the query field or a focused match.
 * @param key - Key value to deliver.
 * @param node - Active keyboard target.
 * @param composing - Whether a text composition is still underway.
 */
function press(key: string, node = element("search-query"), composing = false): void {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, isComposing: composing }));
}

it("ranks literal matches by relevance and stable ID with topic and calendar context", () => {
  const editor = draw();
  expect(enter("Studio")).toHaveLength(0);
  expect(element("search-message").textContent).toContain("Indexing");
  vi.runAllTimers();
  const results = enter("  sTUdio  ");
  expect(results.map((button) => button.dataset.id)).toEqual(["b", "z", "c", "d"]);
  expect(results[0].textContent).toContain("Task · Lübeck · Due 06.03.2032");
  expect(results[1].textContent).toContain("Meeting · Lübeck · 04.03.2032");
  expect(results[2].textContent).toContain("Planned 05.03.2032");
  element("search-archive").click();
  const archived = enter("studio")[0];
  results[0].click();
  expect(editor.openRecord).not.toHaveBeenCalled();
  expect(archived.textContent).toContain("Basel");
  expect(archived.textContent).toContain("Archived");
  archived.click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "a", "meeting-name");
  enter("Lübeck")[0].click();
  expect(editor.chooseTopic).toHaveBeenCalledWith("north");
  enter("Open studio")[0].click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("action", "d", "action-name");
});

it("opens the exact reply or point, including Unicode, punctuation and inert markup", () => {
  const editor = draw();
  vi.runAllTimers();
  expect(enter("  \n ")).toHaveLength(0);
  expect(element("search-message").textContent).toBe("");
  expect(enter("лист")[0].dataset.id).toBe("p");
  expect(enter("   strasse #54.2!")[0].textContent).toContain("<img>");
  expect(element("search-results").querySelector("img")).toBeNull();
  press("Enter", element("search-query"), true);
  expect(editor.openRecord).not.toHaveBeenCalled();
  press("Enter");
  expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "z", "reply-r");
  for (const [phrase, focus] of [
    ["new point", "point-p"],
    ["cafe\u0301", "note-body"],
    ["a + b", "decision-body"],
  ]) {
    enter(phrase)[0].click();
    expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "z", focus);
  }
  expect(enter(".*")).toHaveLength(0);
  expect(element("search-message").textContent).toContain("No results");
  press("Enter");
  expect(editor.openRecord).toHaveBeenCalledTimes(4);
});

it("moves keyboard focus between results and clears the query on Escape", () => {
  draw();
  vi.runAllTimers();
  const [first, second] = enter("studio");
  const box = element("search-query");
  press("ArrowDown");
  expect(document.activeElement).toBe(first);
  press("ArrowDown", first);
  expect(document.activeElement).toBe(second);
  press("ArrowUp", second);
  expect(document.activeElement).toBe(first);
  press("ArrowUp", first);
  expect(document.activeElement).toBe(box);
  press("a");
  press("Escape", first);
  expect(document.activeElement).toBe(box);
  expect(element("search-results").children).toHaveLength(0);
});

it("keeps the destinations distinct when two fields of a meeting match equally", () => {
  const editor = draw({ ...fixture, meetings: [{ ...fixture.meetings[0], note: "Studio" }] });
  vi.runAllTimers();
  const hits = enter("studio");
  const same = hits.filter((hit) => hit.dataset.id === "z");
  expect(same).toHaveLength(2);
  same[1].click();
  expect(editor.openRecord).toHaveBeenLastCalledWith("meeting", "z", "note-body");
});

it("rebuilds from a replacement snapshot after rename, archive, restore and delete", () => {
  const editor = draw();
  enter("Studio");
  const renamed = {
    ...fixture,
    meetings: [{ ...fixture.meetings[0], title: "Camp" }],
    tasks: [],
    occurrences: [],
  };
  draw(renamed, editor);
  vi.runAllTimers();
  expect(element("search-message").textContent).toContain("No results");
  expect(enter("Camp")).toHaveLength(1);
  draw({ ...renamed, topics: [{ ...fixture.topics[0], archived: true }] }, editor);
  vi.runAllTimers();
  expect(element("search-results").children).toHaveLength(0);
  draw(renamed, editor);
  draw(renamed, editor);
  vi.runAllTimers();
  expect(element("search-results").children).toHaveLength(1);
  draw(renamed, editor);
  expect(element("search-results").children).toHaveLength(1);
});

it("discards interrupted work and never publishes another query or repository", () => {
  const editor = draw({
    ...fixture,
    tasks: Array.from({ length: 1100 }, (_, i) => ({ ...fixture.tasks[0], id: String(i) })),
  });
  enter("straße");
  vi.advanceTimersToNextTimer();
  expect(element("search-panel").dataset.index).toBe("building");
  draw({ ...fixture, repositoryId: "bay", replies: [] }, editor);
  expect(element<HTMLInputElement>("search-query").value).toBe("");
  enter("Straße");
  enter("Cafe\u0301");
  vi.runAllTimers();
  expect(element("search-results").textContent).toContain("Café");
  expect(element("search-results").textContent).not.toContain("Straße");
  draw(fixture);
  enter("Studio");
  draw({ ...fixture, repositoryId: "bay", replies: [] });
  vi.runAllTimers();
  expect(element("search-results").children).toHaveLength(0);
});

it("reports an indexing error and rebuilds on demand without editing any stored record", () => {
  const copy = structuredClone(fixture);
  copy.tasks[0].topicId = "missing";
  draw(copy);
  vi.runAllTimers();
  expect(element("search-panel").dataset.index).toBe("failed");
  expect(element("search-message").textContent).toContain("Search unavailable");
  expect(enter("Studio")).toHaveLength(0);
  copy.tasks[0].topicId = fixture.tasks[0].topicId;
  element("search-rebuild").click();
  vi.runAllTimers();
  expect(element("search-panel").dataset.index).toBe("ready");
  expect(element("search-results").children).toHaveLength(4);
  expect(copy).toEqual(fixture);
});

it("pages broad searches so later matches remain reachable without rendering a huge list", () => {
  draw({
    ...fixture,
    tasks: Array.from({ length: 55 }, (_, i) => ({ ...fixture.tasks[0], id: String(i) })),
  });
  vi.runAllTimers();
  expect(enter("studio")).toHaveLength(25);
  element("search-more").click();
  expect(element("search-results").children).toHaveLength(50);
  element("search-more").click();
  expect(element("search-results").children).toHaveLength(56);
  expect(element("search-more").hidden).toBe(true);
});
