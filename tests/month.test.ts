/** @file Keyboard navigation and occurrence counts on the read-only sidebar calendar. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import type { Editor } from "../native-ui/editor";
import { month } from "../native-ui/month";

const data: Workspace = {
  fileName: "Studio.daymark",
  repositoryId: "studio",
  writable: false,
  schemaVersion: 3,
  revision: 1,
  topics: [
    { id: "c", title: "Coastlines" },
    { id: "s", title: "Studio" },
    { id: "a", title: "Archive", archived: true },
  ],
  topicIds: ["c", "s", "a"],
  meetings: [{ id: "review", topicId: "c", title: "Review", day: "2026-12-18" }],
  points: [],
  replies: [],
  links: [],
  tasks: [
    { id: "cover", topicId: "c", title: "Cover", status: "todo" },
    { id: "proof", topicId: "s", title: "Proof", status: "completed" },
    { id: "old", topicId: "a", title: "Old", status: "todo" },
  ],
  occurrences: [
    { id: "x", taskId: "cover", planned: ["2026-12-14", "2026-12-16", "2026-12-16"], due: "2026-12-16" },
    { id: "y", taskId: "cover", planned: [], due: "2026-12-20" },
    { id: "z", taskId: "proof", status: "waiting", planned: ["2026-12-16"], due: null },
    { id: "closed", taskId: "proof", planned: ["2026-12-17"], due: "2026-12-17" },
    { id: "skip", taskId: "cover", status: "not_relevant", planned: ["2026-12-17"], due: null },
    { id: "old", taskId: "old", planned: ["2026-12-17"], due: null },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 0, 2, 0, 15));
  const root = document.createElement("div");
  root.id = "month";
  document.body.replaceChildren(root);
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Render one independent sidebar with a synthetic read-only snapshot.
 * @param anchor - ISO week selection, if the planner is active.
 * @param topic - Topic ID or the combined filter.
 * @returns Editor and navigation spy.
 */
function draw(anchor?: string, topic = "c"): Editor {
  const editor = {
    topic,
    view: anchor === undefined ? "meeting" : "week",
    selected: "review",
    calendar: { anchor: anchor ?? "", workdays: true, card: "2026-12-16" },
    drafts: { data },
    show: vi.fn(),
  } as unknown as Editor;
  month(editor);
  return editor;
}

/**
 * Find a day by its complete ISO identity including adjacent months.
 * @param iso - Exact calendar date.
 * @returns Focusable day control.
 */
function date(iso: string): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('#month [data-date="' + iso + '"]')!;
}

/**
 * Resolve a paging control.
 * @param id - Navigation command suffix.
 * @returns Named button.
 */
function nav(id: string): HTMLButtonElement {
  return document.getElementById("month-" + id) as HTMLButtonElement;
}

/**
 * Send a navigation key through the browser's real listener.
 * @param key - KeyboardEvent key.
 * @returns The focused date after navigation.
 */
function key(key: string): string | undefined {
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
  return (document.activeElement as HTMLElement).dataset.date;
}

it("selects the meeting day, distinguishes local today and aligns a Monday-first cross-year strip", () => {
  const editor = draw();
  expect(document.querySelector(".fm-label")?.textContent).toContain("December");
  expect(document.querySelector(".fm-weekdays")?.textContent).toBe("MTWTFSS");
  expect(document.querySelector(".fm-date")).toBe(date("2026-11-30"));
  expect(date("2027-01-02").getAttribute("aria-current")).toBe("date");
  expect(date("2026-12-18").getAttribute("aria-pressed")).toBe("true");
  expect(date("2026-12-18").tabIndex).toBe(0);
  expect(document.querySelector(".fm-current")?.firstElementChild).toBe(date("2026-12-14"));
  expect(document.querySelectorAll(".fm-date[tabindex='0']")).toHaveLength(1);
  expect(editor.show).not.toHaveBeenCalled();
});

it("counts distinct assignments, separate due dates and open occurrences in the selected topics", () => {
  const before = structuredClone(data);
  const editor = draw();
  expect(date("2026-12-14").title).toContain("1 planned");
  expect(date("2026-12-16").title).toContain("1 planned");
  expect(date("2026-12-16").title).toContain("1 due");
  expect(date("2026-12-16").querySelectorAll(".fm-indicators i")).toHaveLength(2);
  expect(date("2026-12-20").querySelectorAll(".fm-due")).toHaveLength(1);
  editor.topic = "*";
  month(editor);
  expect(date("2026-12-16").title).toContain("2 planned");
  expect(date("2026-12-17").querySelectorAll("i")).toHaveLength(0);
  expect(date("2026-12-16").getAttribute("aria-label")).toContain("16.12.2026");
  editor.topic = "a";
  month(editor);
  expect(date("2026-12-17").title).toContain("1 planned");
  expect(data).toEqual(before);
});

it("pages independently and opens the clicked week without hiding a selected weekend", () => {
  const editor = draw("2026-12-01");
  nav("next").click();
  expect(document.querySelector(".fm-label")?.textContent).toContain("January");
  expect(document.activeElement).toBe(nav("next"));
  expect(date("2027-01-02").tabIndex).toBe(0);
  expect(editor.calendar.anchor).toBe("2026-12-01");
  nav("prev").click();
  expect(date("2026-12-01").tabIndex).toBe(0);
  expect(editor.show).not.toHaveBeenCalled();
  date("2027-01-03").click();
  expect(editor.show).toHaveBeenCalledWith("week", "", "week-select-2027-01-03");
  expect(editor.calendar.anchor).toBe("2027-01-03");
  expect(editor.calendar.workdays).toBe(false);
  expect(editor.calendar.card).toBeUndefined();
  expect(editor.topic).toBe("c");
  expect(editor.drafts.data.writable).toBe(false);
});

it("uses local today without a meeting or valid week anchor and preserves the weekday preference", () => {
  const editor = draw("");
  expect(date("2027-01-02").tabIndex).toBe(0);
  editor.calendar.anchor = "invalid";
  month(editor);
  expect(date("2027-01-02").tabIndex).toBe(0);
  editor.view = "new-task";
  month(editor);
  expect(date("2027-01-02").tabIndex).toBe(0);
  date("2027-01-04").click();
  expect(editor.calendar.workdays).toBe(true);
  nav("today").click();
  expect(editor.calendar.anchor).toBe("2027-01-02");
  editor.view = "meeting";
  editor.selected = "missing";
  month(editor);
  expect(date("2027-01-02").tabIndex).toBe(0);
});

it("moves focus without changing the open view and clamps month jumps through leap day", () => {
  const editor = draw("2028-01-31");
  date("2028-01-31").focus();
  expect(key("PageDown")).toBe("2028-02-29");
  expect(key("ArrowRight")).toBe("2028-03-01");
  expect(key("ArrowLeft")).toBe("2028-02-29");
  expect(key("ArrowUp")).toBe("2028-02-22");
  expect(key("ArrowDown")).toBe("2028-02-29");
  expect(key("Home")).toBe("2028-02-28");
  expect(key("End")).toBe("2028-03-05");
  expect(key("PageUp")).toBe("2028-02-05");
  expect(key("Tab")).toBe("2028-02-05");
  date("2028-02-05").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }));
  expect(document.activeElement).toBe(date("2028-02-05"));
  expect(editor.show).not.toHaveBeenCalled();
  expect(editor.calendar.anchor).toBe("2028-01-31");
  expect(document.querySelectorAll(".fm-date[tabindex='0']")).toHaveLength(1);
});

it("handles six-row months and the first and last supported dates without invalid buttons", () => {
  draw("2026-08-25");
  expect(document.querySelectorAll(".fm-row")).toHaveLength(6);
  draw("0001-02-15");
  nav("prev").click();
  expect(document.activeElement).toBe(nav("today"));
  expect(nav("prev").disabled).toBe(true);
  date("0001-01-01").focus();
  expect(key("ArrowLeft")).toBe("0001-01-01");
  expect(key("PageUp")).toBe("0001-01-01");
  draw("9999-12-31");
  expect(nav("next").disabled).toBe(true);
  expect(document.querySelector(".fm-date[data-date='']")).toBeNull();
  date("9999-12-31").focus();
  expect(key("ArrowRight")).toBe("9999-12-31");
  expect(key("PageDown")).toBe("9999-12-31");
});
