/** @file Exercise the bound keyboard menu against independent generated snapshots. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { bindCommands } from "../native-ui/commands";
import { rememberFocus } from "../native-ui/command-focus";
import { search } from "../native-ui/search";
import { openInTab, openBeside, layoutCommand, layoutState } from "../native-ui/tabs";
import { openResource } from "../native-ui/resources";
import { capture } from "../native-ui/inbox";

vi.mock("../native-ui/tabs", () => ({
  layoutState: vi.fn(),
  layoutCommand: vi.fn(),
  openBeside: vi.fn(),
  openInTab: vi.fn(),
  namedLayout: vi.fn(),
  useLayout: vi.fn(),
}));
vi.mock("../native-ui/resources", () => ({ openResource: vi.fn() }));
vi.mock("../native-ui/inbox", () => ({ capture: vi.fn() }));
const page = new DOMParser().parseFromString(readFileSync("native-ui/index.html", "utf8"), "text/html");
const fixture = {
  repositoryId: "local",
  fileName: "Generated.daymark",
  schemaVersion: 5,
  writable: true,
  revision: 7,
  topicIds: ["bay", "port"],
  topics: [
    { id: "bay", title: "Bay" },
    { id: "port", title: "Port" },
  ],
  meetings: [{ id: "z", title: "Studio", topicId: "bay", note: "Coast", day: "2032-03-08" }],
  points: [{ id: "point", meetingId: "z", text: "<svg> Details" }],
  replies: [],
  occurrences: [],
  links: [],
  tasks: [
    { id: "a", topicId: "port", title: "Studio", status: "todo" as const },
    { id: "b", topicId: "bay", title: "Studio later", status: "todo" as const },
  ],
};
let editor: Editor;
let field: HTMLTextAreaElement;
let find: () => void;
const combo = { ctrlKey: true };

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  document.body.replaceChildren(
    ...Array.from(page.body.children, (child) => document.importNode(child, true)),
  );
  workspace();
  editor = new Editor(structuredClone(fixture), vi.fn());
  search(editor);
  find = vi.fn();
  const host = document.querySelector("main")!;
  bindCommands(editor, host, find);
  field = document.createElement("textarea");
  field.id = "live-selection";
  field.value = "Keep these words";
  host.append(field);
  field.focus();
  field.setSelectionRange(5, 10, "backward");
});
afterEach(() => vi.useRealTimers());

/** Dispatch one real, cancellable chord on the active control.
 * @param key - Physical input as reported by keydown.
 * @param options - Modifier and composition state.
 * @returns Whether the command was consumed.
 */
function press(key: string, options: KeyboardEventInit = {}): boolean {
  return !document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
  );
}

/** Enter a query and collect visible identities.
 * @param query - Search text.
 * @returns Ordered identity list.
 */
function filter(query: string): string[] {
  const input = element<HTMLInputElement>("command-query");
  input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return [...document.querySelectorAll<HTMLElement>("#command-options [role=option]")].map(
    (node) => node.dataset.id!,
  );
}

/** Open the menu and finish its disposable index. */
function open(): void {
  vi.runAllTimers();
  expect(press("K", combo)).toBe(true);
  expect(document.activeElement).toBe(element("command-query"));
}

it("preserves backward selection, draft, rail filter and composing text", () => {
  element<HTMLInputElement>("search-query").value = "kept";
  for (const options of [
    { ctrlKey: true, metaKey: true },
    { ...combo, isComposing: true },
    { ...combo, repeat: true },
    { ...combo, shiftKey: true },
    { ...combo, altKey: true },
    {},
  ])
    expect(press("k", options)).toBe(false);
  field.dataset.composing = "true";
  expect(press("k", combo)).toBe(false);
  delete field.dataset.composing;
  open();
  expect(press("k", combo)).toBe(false);
  filter("Coast");
  expect(press("Enter", { isComposing: true })).toBe(false);
  press("Escape");
  expect(document.activeElement).toBe(field);
  expect([field.value, field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
    "Keep these words",
    5,
    10,
    "backward",
  ]);
  expect(element<HTMLInputElement>("search-query").value).toBe("kept");
  expect(document.querySelector("dialog")).toBeNull();
});

it("ranks exact matches in the current topic before another topic and prefix matches", () => {
  const record = vi.spyOn(editor, "openRecord");
  open();
  expect(filter("studio")).toEqual(["z", "a", "b"]);
  expect(element("command-result-0").textContent).toContain("Meeting · Bay");
  expect(element("command-result-1").textContent).toContain("Task · Port");
  press("ArrowUp");
  press("ArrowDown");
  expect(element("command-query").getAttribute("aria-activedescendant")).toBe("command-result-1");
  press("Enter");
  expect(record).toHaveBeenCalledWith("action", "a", "action-name");
  expect(editor.topic).toBe("port");
});

it("finishes indexing once, resolves an exact point and leaves HTML literal", () => {
  press("k", { metaKey: true });
  expect(filter("Details")).toEqual([]);
  vi.runAllTimers();
  const row = element("command-result-0");
  expect(row.textContent).toContain("<svg> Details");
  expect(row.querySelector("svg")).toBeNull();
  const record = vi.spyOn(editor, "openRecord");
  row.click();
  expect(record).toHaveBeenCalledWith("meeting", "z", "point-point");
});

it("rejects a switched repository, changed revision, missing target and retired tab", () => {
  const navigate = vi.spyOn(editor, "openRecord");
  open();
  filter("Studio");
  editor.drafts.data.repositoryId = "elsewhere";
  press("Enter");
  expect(element("status").textContent).toContain("view changed");
  field.focus();
  open();
  filter("Studio");
  editor.drafts.data.revision++;
  press("Enter");
  field.focus();
  open();
  filter("Studio");
  editor.drafts.data.meetings = [];
  press("Enter");
  expect(editor.paint).not.toHaveBeenCalled();
  open();
  filter("Studio");
  const old = element("command-result-0");
  workspace();
  old.click();
  expect(navigate).not.toHaveBeenCalled();
});

it("searches the reference in place and supports a keyboard return without losing focus", () => {
  open();
  press("?");
  expect(filter("undo")).toEqual(["commandUndo"]);
  press("Enter");
  expect(filter("keyboard")).toEqual(["commandKeys"]);
  press("Enter");
  expect(filter("Shift+Enter")).toContain("commandLine");
  press("Escape");
  expect(filter("missing phrase")).toEqual([]);
  press("Enter");
  expect(element("command-menu").isConnected).toBe(true);
  filter("find in");
  press("Enter");
  expect(find).toHaveBeenCalledOnce();
});

it("reuses navigation barriers and preserves an approved topic destination", () => {
  const wait = vi.fn(() => true);
  editor.saveBeforeNavigation = wait;
  open();
  filter("new task");
  press("Enter");
  expect(wait).toHaveBeenCalledOnce();
  expect(editor.paint).not.toHaveBeenCalled();
  editor.saveBeforeNavigation = undefined;
  for (const [query, view] of [
    ["new task", "new-task"],
    ["New meeting", "new-meeting"],
    ["week", "week"],
  ]) {
    open();
    filter(query);
    press("Enter");
    expect(editor.view).toBe(view);
  }
  open();
  filter("port");
  press("Enter");
  expect(editor.topic).toBe("port");
});

it("runs only the chosen local pin, split or second-view command", () => {
  const state = vi.mocked(layoutState);
  state.mockReturnValue({ layoutEnabled: false, id: "one", pinned: false, split: false });
  open();
  expect(filter("saved workspaces")).toEqual([]);
  filter("pin this");
  press("Enter");
  expect(layoutCommand).toHaveBeenLastCalledWith(editor, "pin");
  open();
  filter("split");
  press("Enter");
  expect(layoutCommand).toHaveBeenLastCalledWith(editor, "split");
  state.mockReturnValue({ layoutEnabled: false, id: "one", pinned: true, split: true });
  open();
  filter("switch panes");
  press("Enter");
  expect(layoutCommand).toHaveBeenLastCalledWith(editor, "swap");
  open();
  filter("close split");
  press("Enter");
  expect(layoutCommand).toHaveBeenLastCalledWith(editor, "close");
  open();
  filter("studio");
  press("Enter", { shiftKey: true });
  expect(openBeside).toHaveBeenCalledWith(editor, "meeting", "z");
  open();
  filter("Studio");
  press("Enter", { ctrlKey: true });
  expect(openInTab).toHaveBeenCalledWith(editor, "meeting", "z");
  open();
  filter("Studio");
  state.mockReturnValue({ layoutEnabled: false, id: "two", pinned: false, split: false });
  press("Enter", { shiftKey: true });
  expect(openBeside).toHaveBeenCalledTimes(1);
});

it("opens resource titles by identity and skips orphan metadata", () => {
  const item = {
    id: "r",
    kind: "snippet" as const,
    topicId: "bay",
    title: "Proof",
    mime: "text/plain",
    hash: "h",
    size: 5,
    filename: null,
  };
  editor.drafts.data.workflows = {
    resources: { items: [item, { ...item, topicId: "missing", id: "x" }], links: [] },
  };
  open();
  expect(filter("proof")).toEqual(["r"]);
  press("Enter");
  expect(openResource).toHaveBeenCalledWith(editor, "r");
  open();
  filter("proof");
  press("Enter", { shiftKey: true });
  expect(openBeside).toHaveBeenCalledWith(editor, "resource", "r");
  open();
  filter("proof");
  press("Enter", { metaKey: true });
  expect(openInTab).toHaveBeenCalledWith(editor, "resource", "r");
});

it("routes capture only outside a dialog, and lists enabled meeting and Inbox commands", () => {
  expect(press(" ", { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(capture).toHaveBeenCalledWith(editor);
  element("meeting-view").hidden = false;
  const point = element("compose-point");
  point.textContent = "Discussion point";
  const handler = vi.fn();
  point.onclick = handler;
  for (const id of ["capture-open", "inbox-open", "resources-open"]) {
    const button = document.createElement("button");
    button.id = id;
    button.onclick = handler;
    element("inbox-slot").append(button);
  }
  editor.drafts.data.workflows = { resources: { items: [], links: [] } };
  for (const query of ["discussion point", "quick capture", "open inbox", "resources"]) {
    open();
    expect(press(" ", { ctrlKey: true, shiftKey: true })).toBe(false);
    filter(query);
    press("Enter");
  }
  expect(handler).toHaveBeenCalledTimes(4);
  expect(capture).toHaveBeenCalledTimes(1);
});

it("keeps long lists keyboard accessible and accepts explicit dialog cancellation", () => {
  editor.drafts.data.tasks = Array.from({ length: 110 }, (_, i) => ({
    ...fixture.tasks[0],
    id: String(i),
  }));
  open();
  expect(filter("studio")).toHaveLength(40);
  for (let i = 0; i < 60; i++) press("ArrowDown");
  expect(element("command-result-60").getAttribute("aria-selected")).toBe("true");
  element("command-options").dispatchEvent(new Event("scroll"));
  expect(element("command-options").childElementCount).toBe(111);
  element("command-menu").dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(document.activeElement).toBe(field);
  open();
  element("command-menu").click();
  expect(document.activeElement).toBe(field);
});

it("restores selection across an explicit same-tab repaint only", () => {
  const restore = rememberFocus();
  const fresh = field.cloneNode(true) as HTMLTextAreaElement;
  fresh.value = field.value;
  field.replaceWith(fresh);
  restore();
  expect(document.activeElement).not.toBe(fresh);
  restore(true);
  expect(document.activeElement).toBe(fresh);
  expect(fresh.selectionDirection).toBe("backward");
  fresh.remove();
  rememberFocus()();
});

it("keeps the original focus through pointer activation and help", () => {
  const trigger = element("search-shortcut");
  const down = new MouseEvent("mousedown", { cancelable: true });
  expect(trigger.dispatchEvent(down)).toBe(false);
  trigger.click();
  const result = element("command-result-0");
  expect(result.dispatchEvent(new MouseEvent("mousedown", { cancelable: true }))).toBe(false);
  element("command-menu").querySelector<HTMLButtonElement>(".command-footer button")!.click();
  expect(filter("undo")).toContain("commandUndo");
  element("command-menu").querySelector<HTMLButtonElement>(".command-bar button")!.click();
  expect(document.activeElement).toBe(field);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("tabindex", "0");
  document.body.append(svg);
  svg.focus();
  rememberFocus()();
  expect(document.activeElement).toBe(svg);
});

it("keeps recent record identities within the editor and drops deleted or hidden entries", () => {
  const host = document.querySelector("main")!;
  editor.show("action", "a");
  bindCommands(editor, host, find);
  editor.show("meeting", "z");
  bindCommands(editor, host, find);
  open();
  expect(filter("")).toContain("a");
  press("Escape");
  editor.show("week");
  bindCommands(editor, host, find);
  open();
  expect(filter("")).toContain("z");
  editor.drafts.data.tasks = [];
  expect(filter("")).not.toContain("a");
  editor.drafts.data.topics[0].archived = true;
  expect(filter("")).not.toContain("z");
  editor.drafts.data.repositoryId = "new-file";
  expect(filter("")).not.toContain("z");
});

it("disambiguates active agenda templates by category and focuses the selected ID", () => {
  const item = {
    id: "detail",
    title: "Audit",
    version: 1,
    category: "Screen",
    guidance: "Consider touch",
    archived: false,
  };
  editor.drafts.data.workflows = {
    sessionbook: {
      templates: [
        { ...item, id: "old", archived: true },
        item,
        { ...item, id: "print", category: "Print" },
      ],
      citations: [],
      origins: [],
      series: [],
    },
  };
  open();
  expect(filter("Audit")).toEqual(["detail", "print"]);
  press("ArrowDown");
  press("Enter");
  expect(document.activeElement?.textContent).toContain("Print");
});

it("saves a named layout, confirms removal and switches by name without importing text", async () => {
  const { namedLayout, useLayout } = await import("../native-ui/tabs");
  const layout = { version: 1 as const, tabs: [], active: "test", pinned: [] };
  vi.mocked(layoutState).mockReturnValue({
    layoutEnabled: true,
    id: "test",
    pinned: false,
    split: false,
  });
  open();
  filter("saved workspaces");
  press("Enter");
  expect(document.querySelector("#workspace-presets")).toBeNull();
  vi.mocked(namedLayout).mockReturnValue(layout);
  vi.mocked(useLayout).mockResolvedValue(true);
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ items: ["Reading"] })
    .mockResolvedValueOnce({ items: ["Reading", "Planning"] })
    .mockResolvedValueOnce({ items: ["Reading"] })
    .mockResolvedValueOnce({ layout });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  try {
    open();
    filter("Saved workspaces");
    press("Enter");
    await vi.advanceTimersByTimeAsync(1);
    const name = element<HTMLInputElement>("preset-name");
    name.value = "  ";
    name.form!.requestSubmit();
    expect(invoke).toHaveBeenCalledTimes(1);
    name.value = "Reading";
    name.dispatchEvent(new Event("input"));
    const form = name.form!;
    expect(form.textContent).toContain("Replace layout");
    name.value = "Planning";
    name.dispatchEvent(new Event("input"));
    form.requestSubmit();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke.mock.calls[1][1].request.edit).toEqual({
      kind: "savePreset",
      name: "Planning",
      layout,
    });
    const rows = document.querySelectorAll<HTMLElement>(".preset-row");
    expect(rows).toHaveLength(2);
    rows[1].querySelector<HTMLButtonElement>(".symbol")!.click();
    rows[1].querySelector<HTMLButtonElement>("button:last-child")!.click();
    expect(invoke).toHaveBeenCalledTimes(2);
    rows[1].querySelector<HTMLButtonElement>(".symbol")!.click();
    rows[1].querySelector<HTMLButtonElement>("button")!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke.mock.calls[2][1].request.edit).toEqual({ kind: "deletePreset", name: "Planning" });
    document.querySelector<HTMLButtonElement>(".preset-row button")!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(useLayout).toHaveBeenCalledWith(editor, layout);
    field.focus();
    open();
    invoke.mockResolvedValueOnce({ items: ["Unsafe"] }).mockResolvedValueOnce({});
    filter("saved workspaces");
    press("Enter");
    await vi.advanceTimersByTimeAsync(1);
    document.querySelector<HTMLButtonElement>(".preset-row button")!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(useLayout).toHaveBeenCalledTimes(1);
    expect(element("workspace-presets").isConnected).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the explicit action when late exact matches appear ahead of it", () => {
  editor.drafts.data.tasks.push({ id: "first", title: "New", topicId: "port", status: "todo" });
  press("k", combo);
  expect(filter("new")).toEqual(["newTask", "newMeeting"]);
  press("ArrowDown");
  vi.runAllTimers();
  expect(element("command-result-0").dataset.id).toBe("first");
  expect(element("command-query").getAttribute("aria-activedescendant")).toBe("command-result-2");
  press("Enter");
  expect(editor.view).toBe("new-meeting");
});

it("routes a particular paragraph to a new tab or second view by child identity", () => {
  open();
  filter("<svg>");
  press("Enter", { shiftKey: true });
  expect(openBeside).toHaveBeenCalledWith(editor, "point", "point");
  open();
  filter("<svg>");
  press("Enter", { ctrlKey: true });
  expect(openInTab).toHaveBeenCalledWith(editor, "point", "point");
});
