/** @file Synthetic report reference set, local inspection and one-use export reviews. */
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

import { reviewTools } from "../native-ui/repository";
import { project } from "../native-ui/report-data";
import { inspect } from "../native-ui/inspector";
import { measure, metrics, pickerReady, elapsed } from "../native-ui/measure";
import { portable } from "../native-ui/portable";
import type { Editor } from "../native-ui/editor";
import { compare } from "../native-ui/timeline-view";

vi.mock("../native-ui/timeline-view", () => ({ compare: vi.fn() }));
const call = vi.fn();
const first = "2020-03-01",
  last = "2020-03-03";
const summary = { completed: { o: first }, focus: [{ id: "clock", day: last, seconds: 93 }] };
const filter = {
  kind: "overdue",
  topic: "",
  name: "Mine",
  until: last,
  start: "",
  end: "",
  group: "none",
  sort: "date",
  columns: "all",
  theme: "light",
  density: "compact",
};
const editor = {
  openRecord: vi.fn(),
  drafts: {
    data: {
      revision: 7,
      topics: [
        { id: "x", title: "Work" },
        { id: "y", title: "Play" },
      ],
      tasks: ["a", "b", "c", "d", "e"].map((id) => ({
        id,
        title: "Test " + id,
        topicId: id === "a" ? "x" : "y",
        status: "open",
      })),
      occurrences: [
        { taskId: "a", due: first },
        { taskId: "b", due: first },
        { taskId: "b", due: first },
        { taskId: "c" },
        { taskId: "d", id: "o", status: "completed" },
        { taskId: "e", status: "completed" },
      ],
      links: [
        { kind: "action", taskId: "a" },
        { kind: "action", taskId: "a" },
        { kind: "other", taskId: "b" },
      ],
      meetings: [
        { id: "m", topicId: "x", title: "Meeting", day: first },
        { id: "n", title: "Other", topicId: "y" },
      ],
      points: [
        { id: "p", meetingId: "m", text: "Pending", awaitingReply: true },
        { id: "q", meetingId: "n", text: "Undated", awaitingReply: true },
        { meetingId: "m" },
      ],
      workflows: {
        resources: { items: [{ id: "r", title: "Image" }] },
        taskflow: { edges: [{ taskId: "b" }, { taskId: "c", followsId: "a" }] },
        timebook: { hours: { [last]: 60, [first]: 0 } },
      },
    },
  },
} as unknown as Editor;
const data = editor.drafts.data;
beforeEach(() => {
  document.body.innerHTML = '<main><div id="file-commands"></div><span id="status"></span></main>';
  Object.assign(data, { schemaVersion: 5, writable: true });
  reviewTools(editor);
  call.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: call });
});
/** Change an accessible field. @param label - Visible name. @param value - Selected key. */
function change(label: string, value: string) {
  const input = document.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!;
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
/** Click a visible action and await the shared operation latch. @param title - Button prefix. */
async function click(title: string) {
  [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(title))!.click();
  await vi.waitFor(() => expect(document.querySelector("main[data-saving]")).toBeNull());
}
it("counts each owner once, keeps zero, handles inclusive dates, undated items and stable ties", () => {
  expect(project(data, filter, summary).filtered.map((r) => r.id)).toEqual(["a", "b"]);
  expect(
    project(data, { ...filter, kind: "completed", start: first, end: first }, summary),
  ).toMatchObject({ days: [[first, 0]], seconds: 0, minutes: 0, filtered: [{ id: "d" }] });
  expect(project(data, { ...filter, start: last, end: last }, summary)).toMatchObject({
    seconds: 93,
    minutes: 60,
    filtered: [],
  });
  expect(project(data, { ...filter, kind: "completed" }, summary).filtered).toHaveLength(2);
  expect(
    project(data, { ...filter, kind: "follow", sort: "title" }, summary).filtered.map((r) => r.id),
  ).toEqual(["a", "c"]);
  expect(
    project(data, { ...filter, topic: "y", kind: "pending", group: "date" }, summary).filtered,
  ).toMatchObject([{ id: "n", focus: "point-q" }]);
});
it("saves, reloads and removes settings and opens the exact source", async () => {
  const missing = { ...filter, topic: "removed" };
  call
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce({ version: 1, items: [missing] })
    .mockImplementation((_, { request }) => request.edit.change);
  await click("Reports");
  change("Saved reports", "Mine");
  expect(document.body.textContent).toContain("0 results");
  change("Saved reports", "");
  await click("Save report");
  expect(call).toHaveBeenCalledTimes(2);
  change("Report name", "Current");
  change("Through", "2000-01-01");
  change("From", "2100-01-01");
  expect(document.body.textContent).toContain("Check the report dates");
  await click("Save report");
  expect(call).toHaveBeenCalledTimes(2);
  change("Through", "");
  expect(document.body.textContent).toContain("Reported —");
  change("From", "");
  change("Group by", "Topic");
  change("Show", "pending");
  expect(
    document.querySelectorAll(".report-card small")[1]?.textContent + document.body.textContent,
  ).toContain("Undated");
  change("Group by", "Date");
  change("Columns", "title");
  await click("Save report");
  change("Saved reports", "Current");
  expect(document.querySelectorAll(".report-card small")).toHaveLength(0);
  await click("Pending");
  expect(editor.openRecord).toHaveBeenCalledWith("meeting", "m", "point-p");
  await click("Delete report");
  expect(document.body.textContent).not.toContain("Current");
});
it("filters change groups across pages and navigates to both owners", async () => {
  const e = {
    time: Date.now(),
    device: "Desk",
    action: "Create",
    change: "group",
    target: "m",
    ids: ["m", "a"],
  };
  call
    .mockResolvedValueOnce({
      events: Array.from({ length: 20 }, (_, i) => ({ ...e, revision: 30 - i })),
    })
    .mockResolvedValueOnce({
      events: [{ ...e, device: "Laptop", action: "Move", ids: [], target: "b", revision: 10 }],
    });
  await click("Activity");
  await vi.waitFor(() => expect(document.querySelectorAll(".activity-row")).toHaveLength(21));
  change("Device", "Desk");
  change("Action", "Create");
  change("Item", "a");
  change("Topic", "x");
  expect(document.querySelectorAll(".activity-row")).toHaveLength(20);
  await click("Meeting");
  await click("Test a");
  await click("Create");
  expect(compare).toHaveBeenCalledWith(editor, 30);
  change("Device", "");
  change("Action", "");
  change("Item", "b");
  expect(document.querySelectorAll(".activity-row")).toHaveLength(0);
  change("Topic", "y");
  expect(document.querySelectorAll(".activity-row")).toHaveLength(1);
  change("From", "2100-01-01");
  change("From", "");
  change("Through", "2000-01-01");
  expect(document.querySelectorAll(".activity-row")).toHaveLength(0);
});
it("requires the protected warning and handles cancelled folder and write separately", async () => {
  const plan = {
    token: "ticket",
    bytes: 100,
    protected: true,
    destination: "Folder",
    omitted: ["Secrets"],
    external: 2,
  };
  call
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...plan, protected: false })
    .mockResolvedValueOnce({ files: 9 });
  await click("Export readable files");
  change("Export scope", "meeting:m");
  await click("Choose folder");
  await click("Choose folder");
  await click("Export readable copy");
  expect(call).toHaveBeenCalledTimes(2);
  document.querySelector<HTMLInputElement>("input")!.click();
  await click("Export readable copy");
  expect(document.body.textContent).not.toContain("Exported");
  portable(data);
  await click("Choose folder");
  await click("Export readable copy");
  expect(document.body.textContent).toContain("Exported 9");
  call.mockResolvedValueOnce(plan).mockRejectedValueOnce("cancelled");
  portable(data);
  await click("Choose folder");
  document.querySelector(".portable")!.dispatchEvent(new Event("close"));
});
it("retains bounded numeric timings and keeps simulated changes local", async () => {
  elapsed("save", 0);
  expect(metrics().saveP95Ms).toBeNull();
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
  pickerReady();
  pickerReady();
  measure();
  measure();
  document.body.dispatchEvent(new Event("input", { bubbles: true }));
  for (let i = 0; i < 257; i++) elapsed("save", performance.now());
  expect(metrics()).toMatchObject({ saveP95Ms: 0, typingP95Ms: expect.any(Number), searchP95Ms: null });
  call.mockResolvedValue({ token: "id", tables: ["tasks"], diagnostic: { count: 5 } });
  await inspect(editor);
  await click("Simulate offline");
  await click("Reconnect");
  await click("Queue");
  await click("Reconnect");
  expect(document.body.textContent).toContain("Conflict");
  await click("Stop simulation");
  expect(call).toHaveBeenCalledTimes(1);
  await click("Export diagnostic");
  expect(document.body.textContent).toContain("exported");
  await inspect(editor);
  call.mockResolvedValueOnce(null);
  await click("Export diagnostic");
  await inspect(editor);
  document.querySelector(".reports")!.dispatchEvent(new Event("close"));
});
