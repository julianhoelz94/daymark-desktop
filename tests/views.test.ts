/** @file Exercise the keyboard controls and command identities of every task projection. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Drafts } from "../native-ui/drafts";
import type { Editor } from "../native-ui/editor";
import { element } from "../native-ui/elements";
import { mount, renderViews } from "../native-ui/views";
import { openResources } from "../native-ui/resources";
import { setStatus } from "../native-ui/taskflow-control";

vi.mock("../native-ui/planner-links", () => ({ meetingLinks: vi.fn() }));
vi.mock("../native-ui/resources", () => ({ openResources: vi.fn() }));
vi.mock("../native-ui/taskflow-control", () => ({ bindTaskMenu: vi.fn(), setStatus: vi.fn() }));

const date = "2026-03-01";
const fixture: Workspace = {
  repositoryId: "folio",
  schemaVersion: 4,
  fileName: "Proof.daymark",
  writable: true,
  revision: 7,
  topicIds: ["paper", "ink"],
  topics: [
    { id: "paper", title: "Paper", color: "#236b68" },
    { id: "ink", title: "Ink", archived: true },
  ],
  links: [],
  meetings: [],
  points: [],
  replies: [],
  tasks: [
    {
      id: "p",
      title: "<img> " + "Proof ".repeat(120),
      topicId: "paper",
      status: "todo",
      priority: 3,
      focus: true,
    },
    { id: "c", title: "Sample", topicId: "paper", status: "waiting" },
    { id: "d", title: "Done", topicId: "paper", status: "completed" },
  ],
  occurrences: [
    { id: "p1", taskId: "p", planned: [date], due: date, originalKey: "2026-02-01" },
    { id: "p2", taskId: "p", planned: ["2026-03-02"], due: null },
    { id: "c", taskId: "c", planned: [], due: "2026-03-03" },
    { id: "d", taskId: "d", planned: [], due: null },
  ],
  workflows: {
    views: { goals: [{ id: "g", title: "New cover", tasks: ["p"] }], estimates: { p: 0 } },
    taskflow: {
      edges: [
        { taskId: "p", parentId: null, followsId: null, hidden: true },
        { taskId: "c", parentId: "p", followsId: null, hidden: false },
      ],
      series: [],
    },
  },
};
const invoke = vi.fn();
let editor: Editor;

/** Mount only this projection's controls on a fresh page. */
function paint(): void {
  document.body.innerHTML =
    '<main><div id="feature-tools"></div><div id="status"></div><section id="views"></section><div id="week-edit"></div><template id="day-selector"><button></button><input type="date" class="native-day"></template></main>';
  if (editor.view !== "action" && editor.view !== "week") renderViews(editor);
  mount(editor);
}

/** Wait for the ordinary host, draft and render queue to finish. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Locate a mounted control by its label. @param caption - Literal button text. @returns Matching button. */
function named(caption: string): HTMLButtonElement {
  return Array.from(document.querySelectorAll("button")).find((b) => b.textContent === caption)!;
}

/** Submit an edited value through the real draft binding. @param id - Stable field. @param value - Typed text. */
async function submit(id: string, value: string): Promise<void> {
  const field = element<HTMLInputElement>(id);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.form!.requestSubmit();
  await settle();
}

/** Inspect the last checked mutation. @returns Submitted edit. */
function last() {
  return invoke.mock.calls.at(-1)![1].request.command.edit;
}

beforeEach(() => {
  vi.clearAllMocks();
  editor = {
    topic: "*",
    selected: "p",
    calendar: { anchor: date, workdays: true },
    view: "board",
    drafts: new Drafts(structuredClone(fixture)),
    paint: vi.fn(paint),
    openRecord: vi.fn(),
    filterTopic: vi.fn((id: string) => {
      editor.topic = id;
      paint();
    }),
    show: vi.fn((name: Editor["view"]) => {
      editor.view = name;
      paint();
    }),
  } as unknown as Editor;
  invoke.mockImplementation(() => structuredClone(editor.drafts.data));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  paint();
});
afterEach(() => vi.unstubAllGlobals());

it("filters hidden and closed work without mutating tasks and keeps combined and archived scopes distinct", () => {
  expect(document.querySelectorAll(".views-lane")).toHaveLength(3);
  expect(document.querySelectorAll(".views-card")).toHaveLength(2);
  expect(element("views").querySelector("img")).toBeNull();
  expect(element("views").textContent).toContain("High");
  expect(element("views").textContent).toContain("0 min");
  document.querySelectorAll<HTMLInputElement>("#views input")[1].click();
  expect(document.querySelectorAll(".views-card")).toHaveLength(3);
  document.querySelector<HTMLInputElement>("#views input")!.click();
  expect(document.querySelectorAll(".views-lane")).toHaveLength(5);
  expect(document.querySelectorAll(".views-card")).toHaveLength(4);
  expect(element("views").textContent).toContain("Unscheduled");
  document.querySelectorAll<HTMLInputElement>("#views input")[1].click();
  editor.topic = "ink";
  paint();
  const select = element<HTMLSelectElement>("views-topic");
  expect(select.options).toHaveLength(3);
  expect(document.querySelectorAll(".views-card")).toHaveLength(0);
  select.value = "paper";
  select.dispatchEvent(new Event("change"));
  expect(editor.filterTopic).toHaveBeenCalledWith("paper");
  expect(invoke).not.toHaveBeenCalled();
});

it("targets the exact instance from dense controls including status, due date, estimates and files", () => {
  const record = document.querySelector<HTMLElement>(".views-card")!;
  expect(record.dataset.occurrence).toBe("p1");
  record.querySelector<HTMLButtonElement>(".views-name")!.click();
  expect(editor.calendar.occurrence).toBe("p1");
  expect(editor.openRecord).toHaveBeenCalledWith("action", "p", undefined);
  named("Deadline").click();
  expect(editor.openRecord).toHaveBeenCalledWith("action", "p", "week-due");
  named("Attachments").click();
  expect(openResources).toHaveBeenCalledWith(editor, { kind: "task", id: "p" });
  expect(record.querySelector(".views-move")!.firstChild!.textContent).toBe("Move");
  const state = record.querySelector("select")!;
  state.value = "waiting";
  state.dispatchEvent(new Event("change"));
  expect(state.value).toBe("todo");
  expect(setStatus).toHaveBeenCalledWith(editor, fixture.occurrences[0], "waiting", "views-status-p1");
});

it("deduplicates plans and due days through day navigation and keeps a failed date editable", async () => {
  element("views-today").click();
  expect(element("views-heading").textContent).toBe("Sunday");
  expect(document.querySelector(".views-census")!.textContent).toContain("1 open · 1 planned · 1 due");
  expect(document.querySelectorAll(".views-card")).toHaveLength(1);
  element("views-prev").click();
  expect(editor.calendar.anchor).toBe("2026-02-28");
  expect(element("views").textContent).toContain("No planned work");
  element("views-next").click();
  expect(editor.calendar.anchor).toBe(date);
  await submit("views-jump", "31.02.2026");
  expect(element("status").classList.contains("error")).toBe(true);
  expect(editor.calendar.anchor).toBe(date);
  await submit("views-jump", "03.03.2026");
  expect(editor.calendar.anchor).toBe("2026-03-03");
  element("views-now").click();
  expect(editor.calendar.anchor).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

it("holds an occurrence and Sunday date through vertical zoom and the switch to Week", () => {
  element("views-month").click();
  expect(document.querySelectorAll(".views-cell")).toHaveLength(42);
  const row = document.querySelector<HTMLButtonElement>(".views-month-item")!;
  expect(row.textContent).toContain("Planned");
  expect(row.textContent).toContain("Due");
  row.click();
  expect(element("views-selection").dataset.occurrence).toBe("p1");
  element("views-more").click();
  expect(element<HTMLButtonElement>("views-more").disabled).toBe(true);
  expect(document.querySelector(".views-month")!.getAttribute("data-zoom")).toBe("3");
  expect(element("views-selection").dataset.occurrence).toBe("p1");
  element("views-less").click();
  element("views-less").click();
  expect(element<HTMLButtonElement>("views-less").disabled).toBe(true);
  expect(document.querySelectorAll(".views-cell")).toHaveLength(42);
  element("views-week").click();
  expect(editor.calendar).toMatchObject({ workdays: false, anchor: date, occurrence: "p1" });
  expect(editor.show).toHaveBeenLastCalledWith("week", "", "week-select-" + date);
});

it("selects another day independently and passes a weekday to Week", () => {
  editor.calendar.anchor = "";
  element("views-month").click();
  editor.calendar.anchor = "unavailable";
  paint();
  expect(editor.calendar.anchor).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  editor.calendar.anchor = date;
  paint();
  element("views-prev").click();
  expect(editor.calendar.anchor).toBe("2026-02-28");
  element("views-next").click();
  element("views-day-2026-03-02").click();
  expect(editor.calendar.occurrence).toBeUndefined();
  element("views-week").click();
  expect(editor.calendar.workdays).toBe(true);
});

it("uses the normal revisioned draft path for goals and estimate corrections including explicit zero", async () => {
  element("views-goals").click();
  await submit("views-title", "Map");
  expect(last()).toEqual({ kind: "create", title: "Map" });
  const option = document.querySelector<HTMLSelectElement>(".views-goal select")!;
  expect(option.options).toHaveLength(3);
  option.value = "c";
  option.dispatchEvent(new Event("change"));
  named("Link task").click();
  await settle();
  expect(last()).toEqual({ kind: "link", goalId: "g", taskId: "c", linked: true });
  const row = document.querySelector<HTMLButtonElement>(".views-goal button")!;
  row.click();
  expect(editor.openRecord).toHaveBeenCalledWith("action", "p");
  named("×").click();
  await settle();
  expect(last().linked).toBe(false);
  named("Remove goal").click();
  await settle();
  expect(last()).toEqual({ kind: "remove", goalId: "g" });
  editor.view = "action";
  paint();
  expect(element<HTMLInputElement>("views-estimate").value).toBe("0");
  await submit("views-estimate", "27");
  expect(last()).toEqual({ kind: "estimate", taskId: "p", minutes: 27 });
  await submit("views-estimate", "");
  expect(last().minutes).toBeNull();
  editor.selected = "c";
  paint();
  expect(element<HTMLInputElement>("views-estimate").value).toBe("");
});

it("keeps every occurrence visible for goal review, including closed tasks and empty filters", () => {
  element("views-review").click();
  expect(document.querySelector(".views-goal")!.textContent).toContain("0 of 2 completed");
  expect(document.querySelector(".views-goal")!.textContent).toContain("To do · 01.02.2026");
  expect(document.querySelectorAll(".views-card")).toHaveLength(4);
  const row = document.querySelectorAll<HTMLButtonElement>(".views-goal button")[1];
  row.click();
  expect(editor.calendar.occurrence).toBe("p2");
  expect(editor.openRecord).toHaveBeenCalledWith("action", "p");
  editor.topic = "ink";
  paint();
  expect(element("views").textContent).toContain("No matching work");
  editor.drafts.data.workflows!.views!.goals[0].tasks = [];
  paint();
  expect(document.querySelector(".views-goal")!.textContent).toContain("0 of 0");
});

it("withholds writes in previews, defers navigation for live edits and skips older schemas", () => {
  const views = editor.drafts.data.workflows!.views!;
  editor.drafts.data.writable = false;
  editor.topic = "";
  paint();
  expect(document.querySelector(".views-status")).toBeNull();
  element("views-goals").click();
  expect(document.querySelector("#views form")).toBeNull();
  expect(document.querySelector(".views-goal select")).toBeNull();
  editor.drafts.data.writable = true;
  views.goals[0].tasks = ["p", "c", "d"];
  paint();
  expect(element("views").textContent).toContain("Every task is linked");
  views.goals = [];
  paint();
  expect(element("views").textContent).toContain("Create a goal");
  editor.saveBeforeNavigation = () => true;
  element("views-open").click();
  expect(editor.view).toBe("goals");
  editor.saveBeforeNavigation = undefined;
  element("views-open").click();
  expect(editor.view).toBe("board");
  editor.drafts.data.workflows = undefined;
  editor.view = "action";
  paint();
  expect(document.getElementById("views-open")).toBeNull();
});

it("opens details beneath the chosen week and dismisses to the same calendar item", () => {
  element("views-month").click();
  expect(element("views-heading").textContent).toBe("March 2026");
  const item = document.querySelector<HTMLButtonElement>(".views-month-item")!;
  expect(item.getAttribute("aria-expanded")).toBe("false");
  item.click();
  const panel = element("views-selection");
  expect(panel.previousElementSibling?.getAttribute("data-day")).toBe(date);
  expect(element(item.id).getAttribute("aria-expanded")).toBe("true");
  panel.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(element("views-selection")).toBe(panel);
  panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(editor.paint).toHaveBeenLastCalledWith(item.id);
  expect(element("views-selection")).toBeNull();
  expect(editor.calendar.occurrence).toBe("p1");
  expect(element(item.id).getAttribute("aria-pressed")).toBe("true");
  element(item.id).click();
  element("views-dismiss").click();
  expect(element("views-selection")).toBeNull();
  element(item.id).click();
  element(item.id).click();
  expect(element("views-selection")).toBeNull();
});

it("keeps counting rules accessible while reducing repeated card labels", () => {
  editor.topic = "paper";
  paint();
  const help = element("views-help");
  expect(element("views-help-note").hidden).toBe(true);
  help.click();
  expect(help.getAttribute("aria-expanded")).toBe("true");
  expect(element("views-help-note").textContent).toContain("Earliest deadline");
  help.click();
  expect(element("views-help-note").hidden).toBe(true);
  expect(document.querySelector(".views-card")!.textContent).not.toContain("Paper");
  expect(element("views").textContent).not.toContain("No priority");
});
