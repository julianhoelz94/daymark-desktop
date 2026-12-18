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
