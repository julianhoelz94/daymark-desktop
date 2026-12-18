/** @file Check shared controls with the complete desktop template and projection state. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi, beforeEach, afterEach } from "vitest";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import type { Workspace } from "../native-ui/bridge";

const source = readFileSync("native-ui/index.html", "utf8");
let editor: Editor;
let data: Workspace;
/** Redraw the same active document. */
function paint(): void {
  workspace();
  editor.render();
}
beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(source, "text/html").body.innerHTML;
  data = {
    repositoryId: "site",
    fileName: "test.daymark",
    writable: true,
    schemaVersion: 4,
    revision: 1,
    topics: [{ id: "coast", title: "Coast" }],
    topicIds: ["coast"],
    meetings: [],
    points: [],
    replies: [],
    tasks: [
      { id: "one", topicId: "coast", status: "todo", title: "Printing" },
      { id: "two", topicId: "coast", status: "completed", title: "Reviewed" },
    ],
    occurrences: [
      { id: "prev", taskId: "one", status: "completed", due: null, planned: [] },
      { id: "now", taskId: "one", status: "todo", due: null, planned: [] },
    ],
    links: [],
    workflows: { views: { goals: [], estimates: {} } },
  };
  editor = new Editor(data, paint);
});
afterEach(() => vi.unstubAllGlobals());

it("keeps open recurring work discoverable and respects explicit selections", () => {
  paint();
  expect(element("task-count").textContent).toBe("1");
  expect(element("planned-days").dataset.id).toBe("now");
  editor.calendar.occurrence = "prev";
  paint();
  expect(element("planned-days").dataset.id).toBe("prev");
  editor.show("meeting", "deleted");
  expect(editor.view).toBe("action");
  editor.topic = "removed";
  editor.show("action", "two");
  expect(editor.topic).toBe("coast");
  editor.show("action", "two");
  expect(element("action-name").textContent).toBe("Reviewed");
});

it.each(["board", "today", "month", "goals", "review"] as const)(
  "retains %s and its topic across navigation",
  (view) => {
    editor.show(view);
    editor.filterTopic("*");
    expect(editor.view).toBe(view);
    expect(element("views").hidden).toBe(false);
    editor.filterTopic("coast");
  },
);

it("adapts an open navigation rail to a narrow viewport and back", () => {
  /** Trigger the active observer after simulating a container change. */
  let resize = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    vi.fn(function (this: object, handler: () => void) {
      resize = handler;
      Object.assign(this, { observe: vi.fn(), disconnect });
    }),
  );
  paint();
  const panel = element("sidebar");
  resize();
  panel.style.position = "fixed";
  resize();
  expect(panel.hidden).toBe(true);
  panel.style.position = "sticky";
  resize();
  expect(panel.hidden).toBe(false);
  panel.remove();
  resize();
  expect(disconnect).toHaveBeenCalledOnce();
});
