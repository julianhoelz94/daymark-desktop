/** @file Date range, navigation, topic filters and safe task creation for the weekly planner. */
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { element, run } from "./elements";
import { calendarDay, text } from "./labels";
import { glyph, icon } from "./symbol";
import { button, dateForm, inputValue, node } from "./week-controls";
import { offset, today, type WeekItem } from "./week-days";
import { undo } from "./week-drag";

/**
 * Use the Thursday rule for ISO week numbers, including a December or January crossover.
 * @param first - Monday at the start of the displayed week.
 * @param last - Last displayed calendar day.
 * @returns A compact title with both full numeric dates available to assistive technology.
 */
function heading(first: string, last: string): HTMLElement {
  const box = node("div", "", "week-caption");
  const middle = offset(first, 3);
  const thursday = Date.parse(middle + "T12:00Z");
  const january = Date.parse(middle.slice(0, 4) + "-01-01T12:00Z");
  const number = 1 + Math.floor((thursday - january) / 604800000);
  const locale = document.documentElement.lang || "en";
  const year = new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: "UTC" });
  const label = node("div", text("weekNumber", { number }), "week-number");
  label.append(node("span", "·"), year.format(thursday));
  const title = node("h2");
  title.id = "week-heading";
  title.tabIndex = -1;
  const same = first.slice(0, 7) === last.slice(0, 7);
  const range = new Intl.DateTimeFormat(locale, { month: same ? "long" : "short", timeZone: "UTC" });
  const start = Number(first.slice(-2)) + (same ? "" : " " + range.format(Date.parse(first)));
  const end = Number(last.slice(-2)) + " " + range.format(Date.parse(last));
  const display = node("span", start + "–" + end);
  display.setAttribute("aria-hidden", "true");
  const toggle = node("button");
  toggle.id = "week-choose";
  toggle.type = "button";
  toggle.title = text("weekJump");
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "week-jump-form");
  toggle.append(
    display,
    glyph("M6 9l6 6 6-6"),
    node("span", calendarDay(first) + " – " + calendarDay(last) + " · " + text("weekJump"), "sr-only"),
  );
  title.append(toggle);
  box.append(label, title);
  return box;
}

/**
 * Apply an optional verified sRGB topic color without accepting arbitrary CSS.
 * @param target - Card or topic filter.
 * @param topic - Topic from this repository.
 */
export function tint(target: HTMLElement, topic: WeekItem["topic"]): void {
  if (topic.color && /^#[a-f0-9]{6}$/i.test(topic.color))
    target.style.setProperty("--topic", topic.color);
}

/**
 * Keep each tab on its current week while narrowing its topic selection.
 * @param editor - Current calendar editor.
 * @returns Named topic controls, with a bounded alternative for large repositories.
 */
function filters(editor: Editor): HTMLElement {
  const group = node("div", "", "week-topics");
  const topics = editor.drafts.data.topics.filter((t) => !t.archived || t.id === editor.topic);
  /** Select the visible topic without modifying any records. @param id - Topic ID or combined view. */
  function choose(id: string): void {
    editor.topic = id;
    editor.calendar.card = undefined;
    editor.paint();
  }
  if (topics.length > 4) {
    const select = node("select");
    select.setAttribute("aria-label", text("topic"));
    select.add(new Option(text("weekAll"), "*"));
    for (const topic of topics) select.add(new Option(topic.title, topic.id));
    select.value = editor.topic;
    select.onchange = () => choose(select.value);
    group.append(select);
    return group;
  }
  for (const topic of topics) {
    const active = editor.topic === topic.id;
    const control = button("", () => choose(active ? "*" : topic.id));
    control.title = active ? text("weekAll") : topic.title;
    control.append(node("span", topic.title));
    control.setAttribute("aria-pressed", String(active));
    tint(control, topic);
    group.append(control);
  }
  return group;
}

/**
 * Navigate with the previous and next week, today, a typed date or a native calendar.
 * @param editor - Active workspace.
 * @param first - Monday of the current week.
 * @param row - Right-aligned controls.
 */
function navigation(editor: Editor, first: string, row: HTMLElement): void {
  /** Move the anchor without changing any saved dates. @param day - Valid ISO date. */
  function go(day: string): void {
    editor.calendar.anchor = day;
    editor.calendar.card = undefined;
    editor.paint();
  }
  const previous = offset(first, -7);
  const next = offset(first, 7);
  const prev = button(text("weekPrev"), () => go(previous), "week-previous");
  const forward = button(text("weekNext"), () => go(next), "week-next");
  prev.disabled = !previous;
  forward.disabled = !next;
  icon(prev, "M15 5l-7 7 7 7");
  icon(forward, "M9 5l7 7-7 7");
  row.append(
    prev,
    button(text("weekToday"), () => go(today()), "week-today"),
    forward,
  );
  offerTask(editor, row, editor.calendar.anchor);
  dateJump(editor.calendar.anchor, go);
}

/**
 * Open the typed date next to the range only on request. Escape returns to the range.
 * @param anchor - Currently selected day.
 * @param go - Navigate to a validated date.
 */
function dateJump(anchor: string, go: (day: string) => void): void {
  const toggle = element<HTMLButtonElement>("week-choose");
  const jump = dateForm(
    element("week-heading").parentElement!,
    "week-jump",
    "weekJump",
    "weekGo",
    calendarDay(anchor),
  );
  jump.hidden = true;
  toggle.onclick = () => {
    jump.hidden = !jump.hidden;
    toggle.setAttribute("aria-expanded", String(!jump.hidden));
    if (!jump.hidden) element<HTMLInputElement>("week-jump").select();
  };
  jump.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      toggle.click();
      toggle.focus();
    }
  };
  jump.querySelector("label")!.className = "sr-only";
  icon(element("week-jump-save"), "M4 12h16m-6-6 6 6-6 6");
  jump.onsubmit = (event) => {
    event.preventDefault();
    return run(async () => go(isoDay(inputValue("week-jump"))));
  };
}

/**
 * Prepare the date range, named filters and accessible workday control.
 * @param editor - Current tab.
 * @param first - Monday of the displayed week.
 * @param last - Last visible calendar day.
 * @returns Utility row above the board.
 */
export function header(editor: Editor, first: string, last: string): HTMLElement {
  const row = node("div", "", "week-header");
  const tools = node("div", "", "week-subhead");
  const nav = node("div", "", "week-navigation");
  const steps = node("div", "", "week-steps");
  nav.append(filters(editor), steps);
  row.append(heading(first, last), nav);
  element("week").append(row, tools);
  navigation(editor, first, steps);
  const back = button(text("weekBack"), () => editor.chooseTopic(editor.topic), "week-back");
  icon(back, "M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5");
  const label = node("label", "", "week-filter");
  const check = node("input");
  check.id = "week-workdays";
  check.type = "checkbox";
  check.checked = editor.calendar.workdays;
  check.onchange = () => {
    editor.calendar.workdays = check.checked;
    editor.paint("week-workdays");
  };
  check.setAttribute("aria-label", text("weekWorkdays"));
  label.title = text("weekWorkdays");
  label.append(check, text("weekShortWorkdays"));
  tools.append(back, label);
  undo(editor, tools);
  return tools;
}

/**
 * Start a standalone task on a chosen day. Existing drafts always take precedence.
 * @param editor - Editor owning the normal standalone task form.
 * @param host - Day heading or unscheduled section.
 * @param day - Optional ISO day for a new plan.
 */
export function offerTask(editor: Editor, host: HTMLElement, day?: string): void {
  if (!editor.drafts.data.writable || !editor.destination()) return;
  const resume = editor.drafts.hasDraft("action-form", editor.topic);
  const name = day ? text("weekNew", { day: calendarDay(day) }) : text("newTask");
  const add = button(resume ? text("weekResume") : name, () => {
    editor.show("new-task");
    if (!day || resume) return;
    const plan = element<HTMLInputElement>("plan");
    if (plan.value) return;
    plan.value = calendarDay(day);
    plan.dispatchEvent(new Event("input", { bubbles: true }));
  });
  add.className = "week-new";
  icon(add, "M4 12h16M12 4v16");
  host.append(add);
}
