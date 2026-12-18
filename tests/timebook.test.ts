/** @file Exercise report validation, local wake windows and shared workflow controls. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { focusButton, minutes, mount } from "../native-ui/timebook";
import { due, permission, watch, type Hours } from "../native-ui/timebook-reminder";
import { dialog, inspectTimeline, save } from "../native-ui/features";
import type { Editor } from "../native-ui/editor";

const commit = vi.fn();
const refresh = vi.fn();
const paint = vi.fn();
const invoke = vi.fn();
let book: Hours;
let editor: Editor;

/** Find one element by its unique selector.
 * @param selector - Fixture location.
 * @returns Form control.
 */
function field(selector: string): HTMLInputElement {
  return document.querySelector(selector)!;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 0, 1, 9, 15));
  vi.clearAllMocks();
  document.body.innerHTML =
    '<template id="day-selector"><input class="native-day"><button></button></template><main><div id="status"></div><div id="feature-tools"></div><div data-occurrence="one"><div class="week-card-controls"><details></details></div></div><div id="action-view"><span id="planned-days" data-id="one"></span></div></main>';
  book = {
    mode: "off",
    elsewhere: false,
    hours: { "2026-12-31": 0 },
    active: null,
    recent: [],
    notices: [],
  };
  editor = {
    paint,
    view: "action",
    drafts: {
      commit,
      refresh,
      data: {
        revision: 1,
        writable: true,
        workflows: { timebook: book },
        topics: [{ id: "studio" }],
        tasks: [{ id: "t", topicId: "studio", status: "todo" }],
        occurrences: [{ id: "one", taskId: "t" }],
      },
    },
  } as unknown as Editor;
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("accepts precise durations through 24 hours and retains a deliberate zero", () => {
  expect(["0:00", " 07:45 ", "24:00", "24:01", "7:60", "7:9", "", "-1:00", "0.1"].map(minutes)).toEqual([
    0,
    465,
    1440,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});

/** Build a local wall clock from a fixed Berlin instant without changing the test process time zone.
 * @param instant - Unambiguous UTC clock value.
 * @returns Calendar components in local test time.
 */
function berlin(instant: string): Date {
  const wall = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(instant));
  return new Date(wall.replace(" ", "T"));
}

it("handles year end, both Berlin DST changes, sleep and repeated wake-ups", () => {
  book.mode = "morning";
  expect(due(book, berlin("2027-01-01T10:59Z"))).toBe("");
  book.hours = {};
  expect(due(book, berlin("2027-01-01T10:59Z"))).toBe("2026-12-31");
  expect(due(book, berlin("2027-01-01T11:00Z"))).toBe("");
  expect(due(book, berlin("2026-03-29T06:00Z"))).toBe("2026-03-28");
  expect(due(book, berlin("2026-10-25T07:01Z"))).toBe("2026-10-24");
  book.mode = "evening";
  expect(due(book, berlin("2026-12-31T22:59Z"))).toBe("2026-12-31");
  expect(due(book, berlin("2026-12-31T23:00Z"))).toBe("");
  book.notices = ["2026-12-31"];
  expect(due(book, berlin("2026-12-31T17:00Z"))).toBe("");
});

it("keeps denied or absent system permissions optional", async () => {
  expect(await permission()).toBe(false);
  const requestPermission = vi
    .fn()
    .mockResolvedValueOnce("denied")
    .mockRejectedValueOnce(Error("disabled"));
  vi.stubGlobal("Notification", { permission: "default", requestPermission });
  expect(await permission()).toBe(false);
  expect(await permission()).toBe(false);
  expect(requestPermission).toHaveBeenCalledTimes(2);
  book.mode = "morning";
  book.elsewhere = true;
  mount(editor);
  field("#daily-hours").click();
  expect(field("dialog").textContent).toContain("Another device");
  expect(field("dialog").textContent).toContain("unavailable");
  field("#hours-mode").value = "evening";
  field("#hours-mode").dispatchEvent(new Event("change"));
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).toHaveBeenCalledWith({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "remind", mode: "evening" },
  });
});

it("keeps the chosen date and unsent correction while saving only the reminder", async () => {
  mount(editor);
  field("#daily-hours").click();
  field(".hours-row button:nth-child(2)").click();
  field("#hours-total").value = "7:35";
  field("#hours-mode").value = "morning";
  field("#hours-mode").dispatchEvent(new Event("change"));
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledWith({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "remind", mode: "morning" },
  });
  field("dialog").remove();
  field("#daily-hours").click();
  expect(field("#hours-date").value).toBe("31.12.2026");
  expect(field("#hours-total").value).toBe("7:35");
  expect(field("output").textContent).toBe("Reported 0:00");
  field("#hours-total").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).toHaveBeenLastCalledWith({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "report", day: "2026-12-31", minutes: 455 },
  });
  field("dialog").remove();
  field("#daily-hours").click();
  expect(field("#hours-total").value).toBe("");
});

it("ignores a permission response after the owning dialog disappears", async () => {
  mount(editor);
  field("#daily-hours").click();
  field("#hours-mode").value = "morning";
  field("#hours-mode").dispatchEvent(new Event("change"));
  field("dialog").remove();
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).not.toHaveBeenCalled();
});

it("offers focus in the exact task menu, including stop and resume", async () => {
  mount(editor);
  field("details button").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(commit).toHaveBeenCalledWith({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "start", occurrenceId: "one" },
  });
  expect(focusButton(editor, "missing")).toBeUndefined();
  book.recent = ["one"];
  expect(focusButton(editor, "one")!.textContent).toContain("Resume");
  book.active = "one";
  expect(focusButton(editor, "other")).toBeUndefined();
  focusButton(editor, "one")!.click();
  expect(commit).toHaveBeenLastCalledWith({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "stop", occurrenceId: "one" },
  });
  await vi.advanceTimersByTimeAsync(0);
  editor.drafts.data.writable = false;
  expect(focusButton(editor, "one")).toBeUndefined();
  document.querySelector("#feature-tools")!.replaceChildren();
  mount(editor);
  field("#daily-hours").click();
  expect(field("#hours-total").disabled).toBe(true);
  expect(field("dialog").textContent).toContain("Focus in progress");
  editor.drafts.data.workflows = undefined;
  mount(editor);
});

it("shows a real zero and keeps malformed input open for correction", async () => {
  mount(editor);
  field("#daily-hours").click();
  expect(field("output").textContent).toBe("Unreported");
  field(".hours-row button:nth-child(2)").click();
  expect(field("#hours-total").value).toBe("0:00");
  field("#hours-date").value = "31.02.2027";
  field("#hours-date").dispatchEvent(new Event("input"));
  expect(field("#hours-total").disabled).toBe(true);
  field(".hours-row button:first-child").click();
  const value = field("#hours-total");
  value.value = "7:60";
  value.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(field(".dialog-error").textContent).toContain("7:30");
  value.value = "7:30";
  value.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).toHaveBeenCalledWith({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "report", day: "2027-01-01", minutes: 450 },
  });
  field("dialog h2 button").click();
  expect(document.querySelector("dialog")).toBeNull();
});

it("observes exactly one successful claim and falls back when a platform denies display", async () => {
  book.mode = "morning";
  book.hours = {};
  const calls = vi.fn();
  vi.stubGlobal(
    "Notification",
    Object.assign(
      vi.fn(function () {
        calls();
        throw Error();
      }),
      { permission: "granted" },
    ),
  );
  expect(await permission()).toBe(true);
  mount(editor);
  await vi.advanceTimersByTimeAsync(500);
  expect(field("#status").textContent).toContain("31.12.2026");
  expect(calls).toHaveBeenCalledTimes(1);
  expect(paint).toHaveBeenCalledOnce();
  field("#daily-hours").remove();
  await vi.advanceTimersByTimeAsync(60000);
  expect(commit).toHaveBeenCalledOnce();
});

it("honors conflicts, modal ownership and host rejections", async () => {
  book.mode = "morning";
  book.hours = {};
  const root = field("main");
  watch(editor, root, book);
  const modal = dialog("Editing");
  await vi.advanceTimersByTimeAsync(500);
  expect(commit).not.toHaveBeenCalled();
  modal.close();
  commit.mockRejectedValueOnce(Error("stale_revision"));
  await vi.advanceTimersByTimeAsync(60000);
  expect(refresh).toHaveBeenCalledOnce();
  commit.mockRejectedValueOnce(Error("invalid_request"));
  await vi.advanceTimersByTimeAsync(60000);
  expect(field("#status").classList.contains("error")).toBe(true);
  commit.mockRejectedValueOnce(Error("stale_revision"));
  save(editor, "timebook", {});
  await vi.advanceTimersByTimeAsync(1);
  expect(field("#status").textContent).toContain("another window");
  commit.mockRejectedValueOnce(Error("invalid_request"));
  save(editor, "timebook", {});
  await vi.advanceTimersByTimeAsync(1);
  expect(field("#status").textContent).toContain("fields");
  await inspectTimeline(editor, { revision: 1 });
  expect(invoke).toHaveBeenCalledOnce();
});

it("lets the native dialog restore focus and retire on close", () => {
  const modal = vi.fn();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: modal });
  try {
    const node = dialog("Hours");
    expect(modal).toHaveBeenCalledOnce();
    node.dispatchEvent(new Event("close"));
    expect(node.isConnected).toBe(false);
  } finally {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  }
});
