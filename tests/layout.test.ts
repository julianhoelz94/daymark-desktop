/** @file Exercise local layout, independent draft checkpoints and shortcut isolation with synthetic records. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element } from "../native-ui/elements";
import { captureShortcut } from "../native-ui/inbox-shortcut";
import { projection } from "../native-ui/layout-projection";
import { LayoutStore, resume, type SavedLayout } from "../native-ui/layout-store";
import { resolveTab, relatedTab } from "../native-ui/layout-target";
import * as resources from "../native-ui/resources";
import { snapshot, type TabView } from "../native-ui/tab-view";
import {
  tabs,
  disposeTabs,
  layoutState,
  layoutCommand,
  openBeside,
  openInTab,
  namedLayout,
  useLayout,
  discardTabs,
} from "../native-ui/tabs";

const fixture: Workspace = {
  repositoryId: "studio",
  fileName: "Paper.daymark",
  writable: true,
  schemaVersion: 5,
  revision: 1,
  tabsEnabled: true,
  topicIds: ["work", "art"],
  topics: [
    { id: "work", title: "Studio" },
    { id: "art", title: "Atlas" },
  ],
  meetings: [
    {
      id: "m",
      topicId: "work",
      title: "Cover",
      note: "Print sample",
      decision: "Keep the serif",
      day: "2026-12-18",
    },
  ],
  points: [{ id: "p", meetingId: "m", text: "Photo?" }],
  replies: [{ id: "r", pointId: "p", text: "The harbour" }],
  tasks: [
    { id: "a", topicId: "art", title: "Set type", status: "todo" },
    { id: "b", topicId: "art", title: "Set type", status: "waiting" },
  ],
  links: [{ kind: "action", meetingId: "m", pointId: "p", replyId: "r", taskId: "a" }],
  occurrences: [
    { id: "o", taskId: "a", planned: ["2026-12-18"], due: "2026-12-21" },
    { id: "u", taskId: "b", planned: [], due: null },
  ],
  workflows: {
    resources: {
      items: [
        {
          id: "resource",
          title: "Swatches",
          kind: "snippet",
          topicId: "art",
          size: 7,
          hash: "local",
          mime: "text/plain",
          filename: null,
        },
      ],
      links: [],
    },
  },
};
let editor: Editor;
let initial: Record<string, unknown>;
let writes: SavedLayout[];
let drafts: TabView[];
let fail = false;
/** Advance the host clock. @param ms - Delay to emulate. @returns Completion of pending work. */
const pause = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** Bind the real draft and tab controllers around a synthetic paragraph. */
function paint(): void {
  document.body.innerHTML =
    '<main class="workspace"><div id="tabs"></div><p id="status"></p><article class="split" id="detail"><input id="search-archive" type="checkbox"><div class="rail-scroll"></div><form id="form"><textarea id="memo"></textarea><button id="submit"></button></form></article><div id="week"><div id="week-grid"></div></div></main>';
  element<HTMLTextAreaElement>("memo").value = editor.drafts.data.meetings[0]?.note ?? "";
  editor.drafts.bind(
    "form",
    "m",
    () => ({ kind: "rename" }),
    () => {},
    paint,
  );
  tabs(editor);
  element("memo").focus();
}

/**
 * Replace the file binding, simulating a fresh web view with no layout globals.
 * @param data - Chosen repository.
 * @param update - Window-scoped initial host response.
 */
async function reopen(data: Workspace, update: Record<string, unknown>): Promise<void> {
  disposeTabs(editor);
  initial = update;
  editor = new Editor(structuredClone(data), paint);
  paint();
  await pause();
}

/** Set an unfinished synthetic paragraph and a backwards selection. @returns The mounted field. */
function draft(): HTMLTextAreaElement {
  const memo = element<HTMLTextAreaElement>("memo");
  memo.focus();
  memo.value = "Keep this detail private";
  memo.dispatchEvent(new Event("input", { bubbles: true }));
  memo.setSelectionRange(2, 10, "backward");
  memo.scrollTop = 41;
  return memo;
}

/** Press one shortcut on the current document. @param key - Physical label. @param init - Modifier keys. @returns Whether handled. */
function key(key: string, init: KeyboardEventInit = {}): boolean {
  return !document.dispatchEvent(
    new KeyboardEvent("keydown", { key, ...init, bubbles: true, cancelable: true }),
  );
}

/** Locate a mounted companion. @returns Second view container. */
function pane(): HTMLElement {
  return element("layout-pane");
}

beforeEach(async () => {
  vi.useFakeTimers();
  initial = { layoutEnabled: true };
  fail = false;
  writes = [];
  drafts = [];
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: vi.fn((_method, { request }) => {
      const edit = request.edit;
      if (edit?.kind === "check") {
        const result = { current: null, recovered: [], incoming: [], returning: false, ...initial };
        initial = {};
        return result;
      }
      if (edit?.kind === "layout") {
        if (fail) throw "storage_error";
        writes.push(structuredClone(edit.layout));
      }
      if (edit?.kind === "save") drafts.push(structuredClone(edit.view));
      return null;
    }),
  });
  editor = new Editor(structuredClone(fixture), paint);
  paint();
  await pause();
});

afterEach(() => {
  disposeTabs(editor);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("resumes a single selected draft beside its exact linked action with pins, filters and scroll", async () => {
  const memo = draft();
  const id = layoutState(editor)!.id;
  editor.writing = "memo";
  editor.calendar = {
    anchor: "2026-12-18",
    workdays: true,
    showClosed: false,
    showHidden: true,
    monthZoom: 3,
    card: "2026-12-18",
    occurrence: "o",
  };
  editor.topic = "*";
  element<HTMLInputElement>("search-archive").checked = true;
  document.documentElement.scrollTop = 140;
  document.querySelector(".rail-scroll")!.scrollTop = 90;
  element("detail").scrollTop = 72;
  element("week-grid").scrollLeft = 63;
  element("week-grid").scrollTop = 31;
  expect(key("P", { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(openBeside(editor, "task", "a")).toBe(true);
  expect(document.activeElement).toBe(memo);
  expect(memo.selectionStart).toBe(2);
  expect(pane().dataset.id).toBe("a");
  expect(pane().textContent).toContain("18.12.2026");
  expect(pane().textContent).toContain("21.12.2026");
  expect(document.getElementById("tab-close")).toBeNull();
  const body = pane().querySelector(".layout-content")!;
  body.scrollTop = 55;
  body.dispatchEvent(new Event("scroll"));
  await pause(450);
  const layout = writes.at(-1)!;
  expect(layout.active).toBe(id);
  expect(layout.pinned).toEqual([id]);
  expect(layout.tabs).toHaveLength(2);
  expect(JSON.stringify(layout)).not.toContain("private");
  expect(drafts).toHaveLength(1);
  const renamed = structuredClone(fixture);
  renamed.tasks[0].title = "Set type on photo";
  await reopen(renamed, { layoutEnabled: true, layout, recovered: drafts });
  expect(layoutState(editor)).toEqual({ id, pinned: true, split: true, layoutEnabled: true });
  expect(editor.topic).toBe("*");
  expect(editor.calendar).toEqual(layout.tabs[0].calendar);
  expect(editor.writing).toBe("memo");
  expect(document.querySelectorAll(".tab-title")).toHaveLength(2);
  expect(pane().textContent).toContain("Set type on photo");
  expect(pane().querySelector(".layout-content")!.scrollTop).toBe(55);
  const restored = element<HTMLTextAreaElement>("memo");
  expect(document.activeElement).toBe(restored);
  expect(restored.value).toBe(memo.value);
  expect([restored.selectionStart, restored.selectionEnd, restored.selectionDirection]).toEqual([
    2,
    10,
    "backward",
  ]);
  expect(restored.scrollTop).toBe(41);
  expect(element<HTMLInputElement>("search-archive").checked).toBe(true);
  expect(document.documentElement.scrollTop).toBe(140);
  expect(document.querySelector(".rail-scroll")!.scrollTop).toBe(90);
  expect(element("detail").scrollTop).toBe(72);
  expect(element("week-grid").scrollLeft).toBe(63);
  expect(element("week-grid").scrollTop).toBe(31);
  const current = element("tab-" + id);
  expect(current.title).toContain("Recovered draft");
  current.focus();
  current.click();
  await pause();
  expect(document.activeElement).toBe(element("memo"));
  expect(element<HTMLTextAreaElement>("memo").selectionEnd).toBe(10);
});

it("swaps by keyboard, retains the draft and closes just the companion", async () => {
  draft();
  expect(key("|", { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(pane().dataset.id).toBe("a");
  expect(key("F6")).toBe(true);
  await pause();
  expect(editor.selected).toBe("a");
  expect(editor.drafts.dirty).toBe(false);
  expect(pane().textContent).toContain("Photo?");
  expect(pane().textContent).toContain("The harbour");
  expect(pane().textContent).toContain("Keep the serif");
  expect(pane().textContent).not.toContain("private");
  element("layout-swap").click();
  await pause();
  expect(editor.selected).toBe("m");
  expect(element<HTMLTextAreaElement>("memo").selectionEnd).toBe(10);
  element("layout-close").focus();
  element("layout-close").click();
  expect(pane()).toBeNull();
  expect(document.activeElement).toBe(element("memo"));
  expect(document.querySelectorAll(".tab-title")).toHaveLength(2);
  expect(layoutCommand(editor, "close")).toBe(false);
  expect(key("F6")).toBe(false);
  element("tab-split").click();
  expect(pane().dataset.id).toBe("a");
  element("tab-pin").click();
  expect(element("tab-pin").getAttribute("aria-pressed")).toBe("true");
  element("tab-pin").click();
  expect(element("tab-pin").getAttribute("aria-pressed")).toBe("false");
  element("tab-split").click();
  expect(pane()).toBeNull();
});

it("suppresses overlapping modifiers, IME, windows with dialogs and repeated presses", async () => {
  const accel = { ctrlKey: true, shiftKey: true };
  for (const other of [{ metaKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }])
    expect(key("P", { ...accel, ...other })).toBe(false);
  const modal = document.createElement("dialog");
  modal.open = true;
  document.body.append(modal);
  expect(key("P", accel)).toBe(false);
  await pause(450);
  expect(writes).toHaveLength(0);
  modal.remove();
  expect(key("?", accel)).toBe(false);
  expect(key("x", { ...accel, code: "Backslash" })).toBe(true);
  await pause(450);
  expect(writes).toHaveLength(1);
  document.dispatchEvent(new Event("selectionchange"));
  await pause(450);
  expect(writes).toHaveLength(1);
  await discardTabs(editor);
  expect(writes).toHaveLength(2);
});

it("shows only the current repository, retries failed writes and flushes before native exit", async () => {
  const old = editor;
  openBeside(old, "task", "a");
  fail = true;
  await pause(450);
  expect(element("status").textContent).toContain("Could not save this layout");
  fail = false;
  window.dispatchEvent(new Event("daymark-close"));
  await pause();
  expect(writes).toHaveLength(1);
  await reopen({ ...fixture, repositoryId: "second" }, { shortcut: "y" });
  expect(pane()).toBeNull();
  expect(captureShortcut()).toMatch(/y/i);
  expect(layoutState(old)).toBeUndefined();
  expect(openBeside(old, "task", "a")).toBe(false);
  expect(layoutCommand(old, "pin")).toBe(false);
  layoutCommand(editor, "pin");
  await pause(1000);
  expect(writes).toHaveLength(1);
  await reopen({ ...fixture, schemaVersion: 4 }, {});
  expect(layoutState(editor)).toBeUndefined();
  expect(layoutCommand(editor, "split")).toBe(false);
  expect(openBeside(editor, "task", "a")).toBe(false);
});

it("reuses exact destinations and allows switching reference tabs without changing the primary", async () => {
  expect(openBeside(editor, "task", "a")).toBe(true);
  expect(openBeside(editor, "action", "a")).toBe(true);
  expect(openBeside(editor, "task", "b")).toBe(true);
  expect(document.querySelectorAll(".tab-title")).toHaveLength(3);
  const choice = pane().querySelector("select")!;
  choice.selectedIndex = 0;
  choice.dispatchEvent(new Event("change", { bubbles: true }));
  expect(pane().dataset.id).toBe("a");
  expect(editor.selected).toBe("m");
  expect(openBeside(editor, "occurrence", "o")).toBe(true);
  expect(pane().dataset.id).toBe("o");
  editor.drafts.data.occurrences.shift();
  tabs(editor);
  expect(pane().textContent).toContain("unavailable");
  editor.drafts.data.occurrences = structuredClone(fixture.occurrences);
  expect(openBeside(editor, "point", "p")).toBe(true);
  expect(pane().querySelector(".layout-highlight")!.textContent).toBe("Photo?");
  expect(openBeside(editor, "reply", "r")).toBe(true);
  expect(pane().querySelector(".layout-highlight")!.textContent).toBe("The harbour");
  expect(openBeside(editor, "meeting", "m")).toBe(true);
  editor.calendar.anchor = "2026-12-18";
  expect(openBeside(editor, "topic", "art")).toBe(true);
  expect(pane().textContent).toContain("Waiting");
  expect(openBeside(editor, "topic", "work")).toBe(true);
  expect(pane().textContent).toContain("No saved items");
  expect(openBeside(editor, "resource", "resource")).toBe(true);
  const open = vi.spyOn(resources, "openResource").mockImplementation(() => {});
  pane().querySelector<HTMLButtonElement>(".layout-content button")!.click();
  expect(open).toHaveBeenCalledWith(editor, "resource", true);
  element("layout-swap").click();
  await pause();
  expect(open).toHaveBeenCalledTimes(2);
  editor.drafts.data.workflows!.resources!.items = [];
  tabs(editor);
  expect(pane().textContent).toContain("unavailable");
  const count = document.querySelectorAll(".tab-title").length;
  layoutCommand(editor, "close");
  expect(document.querySelectorAll(".tab-title")).toHaveLength(count - 1);
});

it("rejects foreign or missing targets and handles obsolete links", () => {
  for (const kind of ["meeting", "topic", "point", "reply", "resource", "occurrence", "task", "unknown"])
    expect(openBeside(editor, kind, "missing")).toBe(false);
  editor.selected = "a";
  editor.view = "action";
  expect(relatedTab(editor).selected).toBe("m");
  editor.drafts.data.meetings = [];
  expect(relatedTab(editor).view).toBe("week");
  editor.drafts.data.links = [];
  expect(relatedTab(editor).view).toBe("week");
  openBeside(editor, "task", "a");
  editor.drafts.data.tasks = [];
  tabs(editor);
  expect(pane().textContent).toContain("unavailable");
});

it("keeps a damaged layout independent from a detached draft and preserves new input during startup", async () => {
  draft();
  await pause(450);
  const layout = writes[0];
  const saved = drafts[0];
  expect(resume(layout, [{ ...saved, view: "new-task" }])[0].view).toBe("new-task");
  await reopen(fixture, { layoutDamaged: true, layoutEnabled: true, recovered: [saved] });
  expect(element("status").textContent).toContain("could not be read");
  expect(element("tabs").textContent).toContain("Recovered draft");
  disposeTabs(editor);
  initial = { layoutEnabled: true, layout, recovered: [saved] };
  editor = new Editor(structuredClone(fixture), paint);
  paint();
  const newer = draft();
  await pause();
  expect(document.activeElement).toBe(newer);
  expect(layoutState(editor)!.id).not.toBe(layout.active);
  expect(document.querySelectorAll(".tab-title")).toHaveLength(2);
});

it("refuses additional tabs at capacity and retains excess recovered drafts for manual review", async () => {
  const base = snapshot(editor);
  const other = resolveTab(editor, "task", "a")!;
  const many = Array.from({ length: 63 }, () => snapshot(editor));
  const layout: SavedLayout = {
    version: 1,
    active: base.id,
    tabs: [base, ...many],
    pinned: [],
    split: many[0].id,
  };
  await reopen(fixture, { layoutEnabled: true, layout });
  expect(openBeside(editor, "task", "a")).toBe(false);
  expect(element("status").textContent).toContain("Close a tab");
  await reopen(fixture, { layoutEnabled: true, layout, recovered: [other] });
  await pause(450);
  expect(writes).toHaveLength(0);
  expect(element("status").textContent).toContain("Close a tab");
});

it("uses the suspended date, projection and topic rather than the live selection", () => {
  const data = editor.drafts.data;
  const tab = snapshot(editor);
  tab.topic = "art";
  tab.calendar.anchor = "2026-12-18";
  data.workflows!.views = {
    estimates: {},
    goals: [{ id: "g", title: "A finished cover", tasks: ["a"] }],
  };
  const host = document.createElement("div");
  tab.view = "week";
  projection(data, tab, host);
  expect(host.textContent).toContain("Unscheduled");
  expect(host.textContent).toContain("18.12.2026");
  host.replaceChildren();
  tab.view = "month";
  projection(data, tab, host);
  expect(host.textContent).toContain("21.12.2026");
  host.replaceChildren();
  tab.view = "today";
  projection(data, tab, host);
  expect(host.textContent).toContain("18.12.2026");
  expect(host.textContent).not.toContain("21.12.2026");
  host.replaceChildren();
  tab.view = "new-task";
  projection(data, tab, host);
  expect(host.childElementCount).toBe(0);
  tab.view = "goals";
  projection(data, tab, host);
  expect(host.textContent).toContain("A finished cover");
  host.replaceChildren();
  tab.view = "review";
  delete data.workflows!.views;
  projection(data, tab, host);
  expect(host.childElementCount).toBe(0);
});

it.each([true, false])(
  "awaits a delayed first window check before acknowledging a draft (primary %s)",
  async (primary) => {
    disposeTabs(editor);
    initial = primary ? { layoutEnabled: true } : {};
    editor = new Editor(structuredClone(fixture), paint);
    paint();
    // A write or modal can defer the startup check until the next one-second poll.
    const screen = document.querySelector("main")!;
    screen.dataset.saving = "true";
    await pause();
    delete screen.dataset.saving;
    draft();
    await pause(450);
    expect(drafts).toHaveLength(1);
    layoutCommand(editor, "pin");
    openBeside(editor, "task", "a");
    expect(writes).toHaveLength(0);
    expect(element("draft-state").textContent).not.toContain("Draft saved");
    await pause(550);
    if (primary) {
      expect(element("draft-state").textContent).not.toContain("Draft saved");
      await pause(30);
      const layout = writes.at(-1)!;
      expect(layout.pinned).toEqual([layout.active]);
      expect(layout.tabs.find((tab) => tab.id === layout.split)?.selected).toBe("a");
    } else expect(writes).toHaveLength(0);
    expect(element("draft-state").textContent).toContain("Draft saved");
  },
);

it("withholds the draft acknowledgement until a last-minute split is durable after repaint", async () => {
  draft();
  await pause(450);
  expect(element("draft-state").textContent).toContain("Draft saved");
  expect(writes.at(-1)?.split).toBeUndefined();
  openBeside(editor, "task", "a");
  paint();
  expect(element("draft-state").textContent).not.toContain("Draft saved");
  await pause(30);
  expect(writes.at(-1)?.split).toBeTruthy();
  expect(element("draft-state").textContent).toContain("Draft saved");
  await reopen(fixture, {
    layoutEnabled: true,
    layout: writes.at(-1),
    recovered: drafts,
    draftDamaged: true,
  });
  expect(element("status").textContent).toContain("draft is damaged");
  expect(pane().dataset.id).toBe("a");
  expect(element<HTMLTextAreaElement>("memo").value).toContain("private");
});

it("opens a destination in a new tab and preserves edits when switching device presets", async () => {
  draft();
  const original = layoutState(editor)!.id;
  expect(openInTab(editor, "task", "unknown")).toBe(false);
  expect(openInTab(editor, "task", "a")).toBe(true);
  await pause();
  expect(editor.selected).toBe("a");
  layoutCommand(editor, "pin");
  openBeside(editor, "task", "b");
  const preset = namedLayout(editor)!;
  expect(preset.tabs).toHaveLength(3);
  expect(JSON.stringify(preset)).not.toContain("private");
  const primary = preset.active;
  const second = preset.split;
  const blank = snapshot(editor);
  const review: SavedLayout = { version: 1, active: blank.id, tabs: [blank], pinned: [] };
  expect(await useLayout(editor, review)).toBe(true);
  expect(layoutState(editor)?.id).not.toBe(blank.id);
  expect(document.querySelectorAll(".tab-title")).toHaveLength(2);
  expect(await useLayout(editor, preset)).toBe(true);
  const activated = namedLayout(editor)!;
  expect(activated.active).not.toBe(primary);
  expect(activated.split).not.toBe(second);
  expect(activated.pinned).toEqual([activated.active]);
  expect(activated.tabs.filter((tab) => tab.id === original)).toHaveLength(1);
  expect(pane().dataset.id).toBe("b");
  element("tab-" + original).click();
  await pause();
  expect(element<HTMLTextAreaElement>("memo").value).toContain("private");
  const many = Array.from({ length: 64 }, () => snapshot(editor));
  expect(await useLayout(editor, { version: 1, tabs: many, pinned: [], active: many[0].id })).toBe(
    false,
  );
  expect(element<HTMLTextAreaElement>("memo").value).toContain("private");
  const old = editor;
  await reopen({ ...fixture, schemaVersion: 4 }, {});
  expect(await useLayout(editor, review)).toBe(false);
  expect(namedLayout(editor)).toBeUndefined();
  expect(namedLayout(old)).toBeUndefined();
  expect(await useLayout(old, review)).toBe(false);
});

it("updates only durable draft checkpoints before a write", async () => {
  await editor.drafts.checkpoint!();
  expect(drafts).toHaveLength(0);
  draft();
  await pause(450);
  expect(drafts).toHaveLength(1);
  await editor.drafts.checkpoint!();
  expect(drafts).toHaveLength(2);
  expect(drafts[0].id).toBe(drafts[1].id);
});

it("queues a reversal even when its previous value was the last acknowledged layout", async () => {
  const signal = new AbortController();
  const baseline = namedLayout(editor)!;
  let next = baseline;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(wait).mockReturnValueOnce(wait);
  const local = new LayoutStore(
    signal.signal,
    () => true,
    () => next,
    write,
    () => {},
  );
  local.enabled = true;
  await local.flush();
  next = { ...baseline, pinned: [baseline.active] };
  local.schedule(true);
  const first = local.flush();
  next = baseline;
  local.schedule(true);
  const undo = local.flush();
  expect(write).toHaveBeenCalledTimes(3);
  expect(write).toHaveBeenLastCalledWith(baseline);
  release();
  await Promise.all([first, undo]);
  signal.abort();
});
