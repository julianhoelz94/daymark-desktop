/** @file Exercise the desktop tab lifecycle and stale draft handling with isolated host replies. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element } from "../native-ui/elements";
import { orphan, protectReply } from "../native-ui/orphan";
import { display, snapshot, type TabView } from "../native-ui/tab-view";
import { discardTabs, disposeTabs, hasDrafts, tabs } from "../native-ui/tabs";

const data: Workspace = {
  repositoryId: "local",
  fileName: "Studio.daymark",
  writable: true,
  schemaVersion: 3,
  revision: 1,
  tabsEnabled: true,
  topicIds: ["work"],
  topics: [{ id: "work", title: "Studio" }],
  meetings: [{ id: "m", topicId: "work", title: "One" }],
  points: [],
  replies: [],
  tasks: [],
  links: [],
  occurrences: [],
};
let editor: Editor;
let updates: Record<string, unknown>;
let saveError = false;
const invoke = vi.fn();

/** Draw a test form with two separate values and the actual production draft bindings. */
function paint(): void {
  document.body.innerHTML =
    '<main><div id="tabs"></div><p id="status"></p><article class="split"><input id="search-archive" type="checkbox"><form id="form"><input id="title"><textarea id="memo"></textarea><button id="submit"></button></form></article><div id="draft-recovery"></div><div id="week"><div id="week-grid"></div></div></main>';
  const first = editor.drafts.data.meetings[0];
  element<HTMLInputElement>("title").value = first.title;
  element<HTMLTextAreaElement>("memo").value = first.note ?? "";
  editor.drafts.bind(
    "form",
    "m",
    (v) => ({ kind: "rename", title: v.title }),
    () => {},
    paint,
  );
  orphan(editor);
  tabs(editor);
  element("title").focus();
}

/** Advance timers without relying on real browser or operating system timing. @param ms - Delay to emulate. */
async function tick(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Enter synthetic text in the current draft. @param name - Field identifier. @param value - Typed input. */
function type(name: string, value: string): void {
  const field = element<HTMLInputElement>(name);
  field.focus();
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Click a command and settle its queued requests. @param id - Stable control ID. */
async function click(id: string): Promise<void> {
  element(id).click();
  await tick();
}

/** Emulate a wake-up after a change. @param delta - Scoped revision or view transfer from the host. */
async function notify(delta: Record<string, unknown>): Promise<void> {
  updates = delta;
  window.dispatchEvent(new Event("pageshow"));
  await tick();
}

/** Inspect only the tab operations issued to the local host. @returns Operation payloads. */
function edits() {
  return invoke.mock.calls.flatMap((call) => call[1].request.edit ?? []);
}

beforeEach(async () => {
  saveError = false;
  updates = {};
  vi.useFakeTimers();
  invoke.mockReset().mockImplementation((_method, { request }) => {
    if (request.kind === "execute") return { ...data, revision: 3 };
    if (request.edit?.kind === "check")
      return { current: null, recovered: [], incoming: [], returning: false, ...updates };
    if (saveError) throw "storage_error";
    return null;
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  editor = new Editor(structuredClone(data), paint);
  paint();
  await tick();
});
afterEach(() => {
  disposeTabs(editor);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("replays the exact checkpointed request after a restart with newer defaults", async () => {
  type("memo", "First");
  await tick(350);
  type("memo", "Final");
  await click("submit");
  const calls = invoke.mock.calls.map((call) => call[1].request);
  const write = calls.findIndex((request) => request.kind === "execute");
  expect(calls[write - 1].edit.kind).toBe("save");
  const recovered: TabView = structuredClone(calls[write - 1].edit.view);
  const original = calls[write].command;
  expect(recovered.drafts.forms["form:m"]).toMatchObject({
    fields: { memo: "Final" },
    retry: { mutationId: original.mutationId, expectedRevision: 1 },
  });

  // Open the last checkpoint that reached the host before the write, without its acknowledgement.
  disposeTabs(editor);
  updates = { recovered: [recovered] };
  editor = new Editor(
    { ...data, revision: 3, meetings: [{ ...data.meetings[0], title: "Next default" }] },
    paint,
  );
  paint();
  await tick();
  await click("tab-" + recovered.id);
  expect(element<HTMLInputElement>("title").value).toBe("One");
  type("memo", "Final");
  await click("submit");
  const commands = invoke.mock.calls.flatMap((call) => call[1].request.command ?? []);
  expect(commands).toEqual([original, original, { version: 1, kind: "read" }]);
  expect(editor.drafts.dirty).toBe(false);
});

it("blocks dispatch if the durable draft cannot record its retry identity", async () => {
  type("title", "Local");
  await tick(350);
  saveError = true;
  await click("submit");
  expect(invoke.mock.calls.some((call) => call[1].request.kind === "execute")).toBe(false);
  expect(editor.drafts.pending("form", "m", "title")).toBe("Local");
  const attempt = editor.drafts.snapshot().forms["form:m"].retry;
  saveError = false;
  type("title", "Updated");
  await click("submit");
  const command = invoke.mock.calls.find((call) => call[1].request.kind === "execute")![1].request
    .command;
  expect(command.title).toBe("Updated");
  expect(command.mutationId).not.toBe(attempt!.mutationId);
});

it("uses the current record or view name and keeps untrusted titles as literal text", () => {
  const title = "<img> Cover review";
  editor.drafts.data.meetings[0].title = title;
  editor.drafts.data.tasks.push({ id: "task", topicId: "work", title: "Fold proof", status: "todo" });
  editor.show("meeting", "m");
  const current = element("tabs").querySelector<HTMLButtonElement>("[aria-current]")!;
  expect(current.textContent).toBe(title);
  expect(current.title).toBe(title + " · Tab 1");
  expect(current.getAttribute("aria-label")).toBe(current.title);
  expect(current.querySelector("img")).toBeNull();
  const documentShape = current.querySelector("path")!.getAttribute("d");
  editor.show("week");
  expect(element("tabs").querySelector(".tab-title")!.textContent).toBe("Week");
  expect(element("tabs").querySelector(".tab-title path")!.getAttribute("d")).not.toBe(documentShape);
  editor.show("new-meeting");
  expect(element("tabs").querySelector(".tab-title")!.textContent).toBe("New meeting");
  editor.show("new-task");
  expect(element("tabs").querySelector(".tab-title")!.textContent).toBe("New task");
  editor.show("action", "task");
  expect(element("tabs").querySelector(".tab-title")!.textContent).toBe("Fold proof");
  editor.drafts.data.tasks = [];
  paint();
  expect(element("tabs").querySelector(".tab-title")!.textContent).toBe("Unavailable item");
});

it("distinguishes repeated names and exposes the active close button as a keyboard sibling", async () => {
  expect(document.getElementById("tab-close")).toBeNull();
  await click("tab-new");
  const [first, second] = element("tabs").querySelectorAll<HTMLButtonElement>(".tab-title");
  expect(first.textContent).toBe(second.textContent);
  expect(first.title).not.toBe(second.title);
  expect(second.nextElementSibling).toBe(element("tab-close"));
  for (const id of ["tab-new", "tab-close", "tab-detach"]) {
    const node = element(id);
    expect(node.title).toBeTruthy();
    expect(node.getAttribute("aria-label")).toBe(node.title);
    expect(node.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(node.textContent).toBe("");
  }
  second.focus();
  second.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(document.activeElement).toBe(first);
  first.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  expect(document.activeElement).toBe(second);
  second.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  element("tab-close").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  expect(second.getAttribute("aria-current")).toBe("page");
});

it("keeps a short week range in view and includes the localized view and position in the tooltip", () => {
  editor.calendar.anchor = "2026-12-18";
  editor.show("week");
  const tab = document.querySelector<HTMLButtonElement>(".tab-title")!;
  expect(tab.textContent?.replace(/\s*–\s*/, "–")).toBe("14–20 Dec");
  expect(tab.title).toContain("Week");
  expect(tab.title).toContain("Tab 1");
  expect(tab.getAttribute("aria-label")).toBe(tab.title);
  editor.calendar.anchor = "2032-01-02";
  paint();
  const range = document.querySelector(".tab-title")!.textContent;
  expect(range).toContain("29 Dec");
  expect(range).toContain("4 Jan");
  editor.calendar.workdays = true;
  paint();
  expect(document.querySelector(".tab-title")!.textContent).toContain("2 Jan");
  editor.calendar = { anchor: "9999-12-31", workdays: false };
  paint();
  expect(document.querySelector(".tab-title")!.textContent).toContain("31 Dec");
});

it("scrolls overflowing tabs with a mouse wheel without capturing pinch zoom", async () => {
  await click("tab-new");
  const strip = document.querySelector<HTMLElement>(".tab-strip")!;
  Object.defineProperties(strip, { clientWidth: { value: 180 }, scrollWidth: { value: 420 } });
  strip.dispatchEvent(new WheelEvent("wheel", { deltaY: 52 }));
  expect(strip.scrollLeft).toBe(52);
  strip.dispatchEvent(new WheelEvent("wheel", { deltaY: 20, ctrlKey: true }));
  expect(strip.scrollLeft).toBe(52);
  strip.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, deltaMode: 1 }));
  expect(strip.scrollLeft).toBeLessThan(52);
});

it("redraws the sloping outline when the tab changes size and unsubscribes on close", () => {
  let resize: ResizeObserverCallback;
  const disconnect = vi.fn();
  const observe = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** Record the callback for a synthetic font resize. @param callback - Layout observer. */
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  disposeTabs(editor);
  paint();
  const item = document.querySelector<HTMLElement>(".tab-item")!;
  expect(observe).toHaveBeenCalledWith(item);
  resize!([{ target: item } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  expect(item.querySelector(".tab-shape")).toBeNull();
  Object.defineProperties(item, { clientWidth: { value: 225 }, clientHeight: { value: 32 } });
  resize!([{ target: item } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  expect(item.querySelector(".tab-shape")?.getAttribute("aria-hidden")).toBe("true");
  expect(item.querySelector(".ridge")?.getAttribute("d")).toBe(
    "M4 4 Q4.5 1.5 7 1.5 H218 Q220.5 1.5 221 4",
  );
  expect(item.querySelector(".tab-title")?.textContent).toBe("One");
  disposeTabs(editor);
  expect(disconnect).toHaveBeenCalled();
});

it("retains a typed selection and scroll during a different-field change and drops stale notifications", async () => {
  type("memo", "Meine Antwort");
  const field = element<HTMLTextAreaElement>("memo");
  field.setSelectionRange(2, 7, "backward");
  field.scrollTop = 88;
  document.documentElement.scrollTop = 66;
  element("week-grid").scrollLeft = 35;
  const newer = { ...data, revision: 2, meetings: [{ ...data.meetings[0], title: "Two" }] };
  field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  await notify({ current: newer });
  expect(editor.drafts.data.revision).toBe(1);
  field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  await tick(1000);
  expect(element<HTMLInputElement>("title").value).toBe("Two");
  const memo = element<HTMLTextAreaElement>("memo");
  expect(memo.value).toBe("Meine Antwort");
  expect(memo.selectionStart).toBe(2);
  expect(memo.selectionEnd).toBe(7);
  expect(memo.selectionDirection).toBe("backward");
  expect(memo.scrollTop).toBe(88);
  expect(document.documentElement.scrollTop).toBe(66);
  expect(element("week-grid").scrollLeft).toBe(35);
  await notify({ current: data });
  await notify({ current: { ...data, repositoryId: "foreign", revision: 50 } });
  expect(editor.drafts.data.revision).toBe(2);
  expect(document.querySelector(".draft-conflict")).toBeNull();
  await click("submit");
  expect(
    invoke.mock.calls.find((c) => c[1].request.kind === "execute")![1].request.command.expectedRevision,
  ).toBe(2);
});

it.each([true, false])("holds both edits until an explicit decision, keep mine %s", async (mine) => {
  type("title", "Local");
  await notify({
    current: { ...data, revision: 2, meetings: [{ ...data.meetings[0], title: "Current" }] },
  });
  expect(element<HTMLInputElement>("title").value).toBe("Local");
  expect(element("form").textContent).toContain("Current");
  await click("submit");
  expect(element("status").textContent).toContain("competing edit");
  expect(invoke.mock.calls.some((c) => c[1].request.kind === "execute")).toBe(false);
  document.querySelectorAll<HTMLButtonElement>(".draft-conflict button")[mine ? 0 : 1].click();
  expect(element<HTMLInputElement>("title").value).toBe(mine ? "Local" : "Current");
  expect(editor.drafts.hasDraft("form", "m")).toBe(mine);
  await click("submit");
  expect(editor.drafts.dirty).toBe(false);
});

it("keeps week state and drafts independent across navigation, close confirmation and discard", async () => {
  editor.calendar = { anchor: "2032-01-02", workdays: true, occurrence: "q" };
  editor.topic = "*";
  element<HTMLInputElement>("search-archive").checked = true;
  type("memo", "Local");
  await tick(350);
  expect(element("draft-state").textContent).toContain("saved on this device");
  expect(element("draft-state").title).toBe(element("draft-state").textContent);
  const first = document.querySelector<HTMLElement>("#tabs [aria-current]")!.id;
  await click(first);
  await click("tab-new");
  editor.calendar.anchor = "2032-02-02";
  editor.topic = "work";
  expect(editor.drafts.dirty).toBe(false);
  expect(hasDrafts(editor)).toBe(true);
  await click(first);
  expect(editor.calendar.anchor).toBe("2032-01-02");
  expect(editor.topic).toBe("*");
  expect(element<HTMLInputElement>("search-archive").checked).toBe(true);
  expect(element<HTMLTextAreaElement>("memo").value).toBe("Local");
  await click("tab-close");
  await tick(1);
  expect(document.activeElement).toBe(element("tab-keep"));
  await click("tab-keep");
  await tick(1);
  expect(document.activeElement).toBe(element(first));
  await click("tab-close");
  await click("tab-discard");
  expect(edits().some((e) => e.kind === "clear")).toBe(true);
  expect(hasDrafts(editor)).toBe(false);
  await click("tab-new");
  await click("tab-close");
  expect(document.getElementById("tab-close")).toBeNull();
});

it("moves a draft to a detached view, returns it and flushes before closing the empty recipient", async () => {
  type("memo", "Move");
  await click("tab-detach");
  const transferred = edits().find((e) => e.kind === "detach").view as TabView;
  expect(transferred.drafts.forms["form:m"].fields.memo).toBe("Move");
  expect(editor.view).toBe("week");
  await notify({ incoming: [transferred], returning: true });
  expect(element<HTMLTextAreaElement>("memo").value).toBe("Move");
  await click("tab-return");
  expect(
    edits()
      .slice(-3)
      .map((e) => e.kind),
  ).toEqual(["save", "return", "leave"]);
});

it("opens a recovered draft without replacing an active editor and clears only this binding", async () => {
  type("memo", "Earlier");
  const tab = snapshot(editor, snapshot(editor));
  type("memo", "Now");
  await notify({ recovered: [tab] });
  expect(element("tabs").textContent).toContain("Recovered draft");
  expect(element<HTMLTextAreaElement>("memo").value).toBe("Now");
  await click("tab-" + tab.id);
  expect(element<HTMLTextAreaElement>("memo").value).toBe("Earlier");
  await discardTabs(editor);
  expect(edits().filter((e) => e.kind === "clear")).toHaveLength(2);
  disposeTabs(editor);
  expect(hasDrafts(editor)).toBe(true);
  const count = edits().length;
  await notify({ current: data });
  await tick(2000);
  expect(edits()).toHaveLength(count);
});

it("waits for the write and keeps editing on failed save before a later close succeeds", async () => {
  type("memo", "Pending");
  saveError = true;
  await tick(400);
  expect(element("draft-state").textContent).toContain("Could not save");
  const main = document.querySelector("main")!;
  main.inert = true;
  window.dispatchEvent(new Event("daymark-close"));
  window.dispatchEvent(new Event("daymark-close"));
  await tick(50);
  expect(edits().some((e) => e.kind === "leave")).toBe(false);
  main.inert = false;
  await tick(50);
  expect(edits().some((e) => e.kind === "leave")).toBe(false);
  saveError = false;
  window.dispatchEvent(new Event("daymark-close"));
  await tick();
  expect(
    edits()
      .slice(-2)
      .map((e) => e.kind),
  ).toEqual(["save", "leave"]);
});

it("pauses checks for preview and cancels preview before a native close", async () => {
  element("tabs").remove();
  await tick(2000);
  expect(edits().filter((e) => e.kind === "check")).toHaveLength(1);
  window.dispatchEvent(new Event("daymark-close"));
  await tick();
  expect(invoke.mock.calls.at(-2)![1].request.kind).toBe("cancelPreview");
  expect(edits().at(-1).kind).toBe("leave");
});

it("handles an unavailable subscriber and a deleted task without changing the saved owner", async () => {
  invoke.mockRejectedValueOnce("storage_error");
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(element("status").classList.contains("error")).toBe(true);
  const tab = snapshot(editor);
  display(editor, { ...tab, view: "action", selected: "deleted" });
  expect(editor.view).toBe("week");
  await editor.drafts.commit({ kind: "other" });
  expect(editor.drafts.data.revision).toBe(3);
});

it("retains a suspended draft when a different window archives its topic", async () => {
  type("memo", "Hidden field");
  const original = document.querySelector<HTMLElement>("#tabs [aria-current]")!.id;
  await click("tab-new");
  type("memo", "Current field");
  const next = { ...data, revision: 2, topics: [{ ...data.topics[0], archived: true }] };
  await notify({ current: next });
  expect(element<HTMLTextAreaElement>("memo").value).toBe("Current field");
  await notify({ current: { ...data, revision: 3 } });
  await click(original);
  expect(element<HTMLTextAreaElement>("memo").value).toBe("Hidden field");
  expect(document.querySelector("#tabs button")!.id).toBe(original);
});

it("keeps a failed checkpoint warning on screen until a new acknowledgement", async () => {
  saveError = true;
  type("memo", "Never acknowledged");
  await tick(380);
  await notify({ current: { ...data, revision: 2 } });
  expect(element("draft-state").textContent).toContain("Could not save");
  saveError = false;
  type("memo", "Acknowledged");
  await tick(380);
  expect(element("draft-state").textContent).toContain("Draft saved");
});

it("protects only the exact reply in a suspended tab, including image-only drafts", async () => {
  editor.drafts.load({
    forms: {
      "agenda-reply-text-r:r": { base: {}, fields: { "reply-text-r": "Updated" } },
      "action-form:s": { base: {}, fields: { task: "Sketch" } },
    },
    images: { t: "aGVsbG8=" },
  });
  await click("tab-new");
  expect(protectReply(editor, "unrelated")).toBe(false);
  for (const id of ["r", "s", "t"]) expect(protectReply(editor, id)).toBe(true);
  expect(element("status").textContent).toContain("Another tab");
});

it("recovers exact reply and action drafts after remote deletion and discards each separately", async () => {
  const reply = " Review <img>\nsecond line ";
  const task = { task: "Design", plan: "02.02.2032", deadline: "05.02.2032" };
  const png = "iVBORw0KGgo=";
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  editor.drafts.data.replies.push({ id: "r", pointId: "p", text: "Original" });
  editor.drafts.load({
    forms: {
      "agenda-reply-text-r:r": { base: {}, fields: { "reply-text-r": reply } },
      "action-form:r": { base: {}, fields: task },
      "action-form:work": { base: {}, fields: { task: "Independent" } },
      "action-form:*": { base: {}, fields: { task: "Combined" } },
    },
    images: { r: png },
  });
  editor.show("week");
  expect(document.querySelector(".draft-conflict")).toBeNull();
  await notify({ current: { ...data, revision: 2 } });
  const banners = document.querySelectorAll<HTMLElement>("#draft-recovery > .draft-conflict");
  expect(banners).toHaveLength(2);
  const [paragraph, action] = banners;
  expect(paragraph.querySelector("img")).toBeNull();
  expect(paragraph.querySelector("textarea")!.value).toBe(reply);
  expect(Array.from(action.querySelectorAll("input"), (field) => field.value)).toEqual([
    ...Object.values(task),
    png,
  ]);
  paragraph.querySelector("button")!.click();
  await tick();
  expect(writeText).toHaveBeenCalledWith(reply);
  expect(element("status").textContent).toContain("Copied");
  action.querySelectorAll("button")[3].click();
  await tick();
  expect(writeText).toHaveBeenCalledWith(png);
  const image = action.querySelectorAll("input")[3];
  expect(image.selectionEnd).toBe(png.length);
  expect(element("status").textContent).toContain("Ctrl+C");
  paragraph.querySelector<HTMLButtonElement>(".danger")!.click();
  expect(editor.drafts.hasDraft("agenda-reply-text-r", "r")).toBe(false);
  expect(editor.drafts.image("r")).toBe(png);
  action.querySelector<HTMLButtonElement>(".danger")!.click();
  expect(editor.drafts.image("r")).toBeUndefined();
  expect(editor.drafts.hasDraft("action-form", "r")).toBe(false);
  expect(editor.drafts.hasDraft("action-form", "work")).toBe(true);
  expect(document.querySelector(".draft-conflict")).toBeNull();
  expect(invoke.mock.calls.some((c) => c[1].request.kind === "execute")).toBe(false);
});

it("retrieves a staged image even if the linked task form had no text yet", () => {
  editor.drafts.stage("gone", "iVBORw0KGgo=");
  paint();
  const banner = document.querySelector(".draft-conflict")!;
  expect(banner.querySelector("input")!.value).toBe("iVBORw0KGgo=");
  banner.querySelector<HTMLButtonElement>(".danger")!.click();
  expect(editor.drafts.dirty).toBe(false);
});
