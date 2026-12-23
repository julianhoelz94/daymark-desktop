/** @file Exercise explicit dated references without inferring identity from text. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element } from "../native-ui/elements";
import { meetingLinks } from "../native-ui/planner-links";

const day = "2026-12-18";
const source: Workspace = {
  repositoryId: "studio",
  fileName: "Studio.daymark",
  schemaVersion: 4,
  revision: 8,
  writable: true,
  topicIds: ["topic"],
  topics: [{ id: "topic", title: "Studio" }],
  meetings: [
    { id: "first", title: "Proof", topicId: "topic", day: "2026-12-30" },
    { id: "second", title: "Proof", topicId: "topic", day: "2026-12-17" },
    { id: "third", title: "Proof", topicId: "topic", day },
  ],
  points: [
    { id: "review", meetingId: "second", text: "Paper?" },
    { id: "ask", meetingId: "third", text: "Paper?" },
  ],
  replies: [
    { id: "one", pointId: "review", text: "Smooth" },
    { id: "two", pointId: "review", text: "Smooth" },
  ],
  tasks: [{ topicId: "topic", id: "a", title: "Proof", status: "todo" }],
  occurrences: [{ id: "instance", taskId: "a", planned: [day], due: null }],
  links: [
    { kind: "action", taskId: "b", meetingId: "first", pointId: null, replyId: null },
    { kind: "agenda", taskId: "a", meetingId: "first", pointId: null, replyId: null },
    { kind: "action", taskId: "a", meetingId: "second", pointId: "review", replyId: "two" },
    { kind: "agenda", taskId: "a", meetingId: "third", pointId: "ask", replyId: null },
  ],
  workflows: { planner: { limit: 500 } },
};
let editor: Editor;
const paint = vi.fn();

/** Mount the exact controls used on each card or task detail. */
function display(): void {
  const { tasks, topics, occurrences } = editor.drafts.data;
  const host = element("host");
  host.replaceChildren();
  meetingLinks(editor, { task: tasks[0], topic: topics[0], occurrence: occurrences[0] }, host);
}

beforeEach(() => {
  paint.mockClear();
  const host = document.createElement("main");
  const content = document.createElement("div");
  content.id = "host";
  const message = document.createElement("div");
  message.id = "status";
  host.append(content, message);
  document.body.replaceChildren(host);
  editor = new Editor(structuredClone(source), paint);
  editor.calendar.anchor = day;
  display();
});

afterEach(() => vi.unstubAllGlobals());

it("distinguishes agenda and action icons and keeps all dates in the information panel", () => {
  element("host").className = "week-meta";
  display();
  const links = document.querySelectorAll<HTMLButtonElement>(".planner-link");
  expect(links[0].title).toBe("Agenda · 18.12.2026 · Proof");
  expect(links[1].title).toBe("Action item · 17.12.2026 · Proof");
  expect(links[0].querySelector("path")!.getAttribute("d")).not.toBe(
    links[1].querySelector("path")!.getAttribute("d"),
  );
  expect(links[2].closest("details")).not.toBeNull();
  expect(document.querySelector(".planner-reference .symbol")).toBeNull();
  element("host").className = "week-info";
  display();
  expect(document.querySelector("details")).toBeNull();
  expect(document.querySelectorAll(".planner-reference .symbol")).toHaveLength(3);
  expect(element("host").textContent).toContain("Agenda · 30.12.2026 · Proof");
});

it("shows the two nearest meetings, opens the exact second response and keeps all other references accessible", () => {
  const links = document.querySelectorAll<HTMLButtonElement>(".planner-link");
  expect(links).toHaveLength(3);
  expect(links[0].textContent).toBe("Agenda · 18.12.2026");
  expect(links[1].textContent).toBe("Action item · 17.12.2026");
  expect(links[2].closest("details")!.querySelector("summary")!.textContent).toBe("+1 more");
  links[0].click();
  expect(editor.selected).toBe("third");
  expect(paint).toHaveBeenLastCalledWith("point-ask");
  links[1].click();
  expect(editor.reply).toBe("two");
  expect(editor.calendar.occurrence).toBe("instance");
  expect(paint).toHaveBeenLastCalledWith("reply-two");
  links[2].click();
  expect(paint).toHaveBeenLastCalledWith("meeting-name");
});

it("resolves current titles and dates while a read-only calendar hides unlink commands", () => {
  const data = editor.drafts.data;
  data.meetings[1].title = "Moved";
  data.meetings[1].day = "2027-01-02";
  data.writable = false;
  display();
  expect(document.querySelector<HTMLButtonElement>("details .planner-link")!.title).toBe(
    "Action item · 02.01.2027 · Moved",
  );
  expect(document.querySelector(".symbol")).toBeNull();
  data.links = [];
  display();
  expect(element("host").children).toHaveLength(0);
});

it("does not retarget a broken meeting, question or response link by title", () => {
  const data = editor.drafts.data;
  data.meetings.shift();
  data.points.pop();
  data.replies.pop();
  display();
  const links = document.querySelectorAll<HTMLButtonElement>(".planner-link");
  expect(links).toHaveLength(3);
  for (const link of links) {
    element("status").textContent = "";
    link.click();
    expect(element("status").textContent).toContain("unavailable");
  }
  expect(paint).not.toHaveBeenCalled();
});

it("explains unlink, allows cancellation and submits only the reviewed tuple", async () => {
  const invoke = vi.fn().mockResolvedValue(source);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const unlink = document.querySelector<HTMLButtonElement>(".planner-reference .symbol")!;
  unlink.click();
  expect(document.querySelector("dialog")!.textContent).toContain("other meeting links");
  expect(document.activeElement!.textContent).toBe("Cancel");
  (document.activeElement as HTMLElement).click();
  expect(invoke).not.toHaveBeenCalled();
  unlink.click();
  document.querySelector<HTMLButtonElement>("dialog > button:last-child")!.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(invoke.mock.calls[0][1].request.command).toMatchObject({
    kind: "workflow",
    feature: "planner",
    edit: {
      kind: "unlink",
      relation: "agenda",
      taskId: "a",
      meetingId: "third",
      pointId: "ask",
      replyId: null,
    },
  });
});

it("opens the meeting action directly for legacy actions without a reply", () => {
  const data = editor.drafts.data;
  data.links = [{ kind: "action", taskId: "a", meetingId: "first", pointId: null, replyId: null }];
  display();
  document.querySelector<HTMLButtonElement>(".planner-link")!.click();
  expect(paint).toHaveBeenLastCalledWith("agenda-action-a");
});
