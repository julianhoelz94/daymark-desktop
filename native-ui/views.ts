/** @file Coordinate tab-local task projections without creating a second task model. */
import type { Editor } from "./editor";
import { element, run } from "./elements";
import { toolbar } from "./features";
import { calendarDay, text } from "./labels";
import { isoDay } from "./date-field";
import { icon } from "./symbol";
import { button, dateForm, inputValue, node } from "./week-controls";
import { offset, today } from "./week-days";
import { board, dayView, visible } from "./views-board";
import { rows, monthGrid } from "./views-data";
import { manage } from "./views-goals";
import { month } from "./views-month";
import { review } from "./views-review";

const pages = {
  board: "viewsBoard",
  today: "viewsToday",
  month: "viewsMonth",
  goals: "viewsGoals",
  review: "viewsReview",
} as const;

/**
 * Keep one estimate with the task and protect dirty input through the standard draft lifecycle.
 * @param editor - Writable task editor.
 */
function estimate(editor: Editor): void {
  const value = editor.drafts.data.workflows!.views!.estimates[editor.selected];
  const form = node("form", "", "views-tools");
  form.id = "views-estimate-form";
  const label = node("label", text("viewsEstimate"));
  const field = node("input");
  field.type = "number";
  field.min = "0";
  field.max = "1440";
  field.id = "views-estimate";
  field.value = value === undefined ? "" : String(value);
  label.htmlFor = field.id;
  const submit = node("button", text("viewsSetEstimate"));
  submit.type = "submit";
  form.append(label, field, submit, node("small", text("viewsEstimateHint")));
  element("week-edit").append(form);
  editor.drafts.bind(
    form.id,
    editor.selected,
    (v) => ({
      kind: "workflow",
      feature: "views",
      edit: {
        kind: "estimate",
        taskId: editor.selected,
        minutes: v[field.id] ? Number(v[field.id]) : null,
      },
    }),
    () => {},
    () => editor.paint(field.id),
  );
}

/**
 * Add one sidebar command. Give the active document a chance to save before navigation.
 * @param editor - Current workspace or preview.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (!data.workflows?.views) return;
  toolbar("views-open", text("viewsOpen"), "M3 4h18v16H3zM9 4v16M15 4v16M6 8h.1M12 8h.1M18 8h.1", () => {
    /** Enter the board after any active document edit is acknowledged. */
    const navigate = () => editor.show("board");
    if (!editor.saveBeforeNavigation?.(navigate)) navigate();
  });
  if (data.writable && editor.view === "action") estimate(editor);
}

/**
 * Preserve a selected weekend when crossing from the full month to a weekday-only week.
 * @param editor - Active tab.
 */
function openWeek(editor: Editor): void {
  const state = editor.calendar;
  if (new Date(state.anchor + "T12:00Z").getUTCDay() % 6 === 0) state.workdays = false;
  state.card = undefined;
  editor.show("week", "", "week-select-" + state.anchor);
}

/**
 * Keep topic switches local to a projection and avoid mixing archived topics into All.
 * @param editor - Current tab.
 * @returns Filter selector with visible topic labels and stable ID values.
 */
function topic(editor: Editor): HTMLElement {
  const select = node("select");
  select.id = "views-topic";
  select.setAttribute("aria-label", text("topic"));
  select.add(new Option(text("weekAll"), "*"));
  for (const row of editor.drafts.data.topics)
    if (!row.archived || row.id === editor.topic) select.add(new Option(row.title, row.id));
  select.value = editor.topic || "*";
  select.onchange = () => editor.filterTopic(select.value);
  return select;
}

/**
 * Navigate days and months without changing work. Typed dates follow the normal German convention.
 * @param editor - Active projection.
 * @param host - Container for navigation.
 */
function navigate(editor: Editor, host: HTMLElement): void {
  const { anchor } = editor.calendar;
  const monthly = editor.view === "month";
  const grid = monthGrid(anchor);
  const previous = monthly ? grid.previous : offset(anchor, -1);
  const next = monthly ? grid.next : offset(anchor, 1);
  /** Change only the selected date. @param date - Checked destination day. */
  function go(date: string): void {
    editor.calendar.anchor = date;
    editor.calendar.card = undefined;
    editor.paint();
  }
  const tools = node("div", "", "views-tools");
  const back = button(
    text(monthly ? "viewsPreviousMonth" : "viewsPrevious"),
    () => go(previous),
    "views-prev",
  );
  const forward = button(text(monthly ? "viewsNextMonth" : "viewsNext"), () => go(next), "views-next");
  icon(back, "M15 5l-7 7 7 7");
  icon(forward, "M9 5l7 7-7 7");
  back.disabled = !previous;
  forward.disabled = !next;
  tools.append(
    back,
    button(text("weekToday"), () => go(today()), "views-now"),
    forward,
  );
  host.append(tools);
  const jump = dateForm(tools, "views-jump", "weekJump", "weekGo", calendarDay(anchor));
  element("views-jump").setAttribute("aria-label", text("weekJump"));
  jump.onsubmit = (event) => {
    event.preventDefault();
    void run(async () => go(isoDay(inputValue("views-jump"))));
  };
}

/**
 * Draw one fresh projection from the committed snapshot. Calendar selection belongs to the tab.
 * @param editor - Tab on a projected page.
 * @returns Focus target for navigation.
 */
export function renderViews(editor: Editor): string {
  const host = element("views");
  const data = editor.drafts.data;
  const page = editor.view as keyof typeof pages;
  try {
    editor.calendar.anchor = isoDay(editor.calendar.anchor || today());
  } catch {
    editor.calendar.anchor = today();
  }
  const title = node("h2", text(pages[page]));
  title.id = "views-heading";
  title.tabIndex = -1;
  const bar = node("div", "", "views-tools views-bar");
  for (const key of Object.keys(pages) as (keyof typeof pages)[]) {
    const link = button(text(pages[key]), () => editor.show(key), "views-" + key);
    if (page === key) link.setAttribute("aria-current", "page");
    bar.append(link);
  }
  bar.append(button(text("showWeek"), () => openWeek(editor), "views-week"));
  const tools = node("div", "", "views-tools");
  tools.append(title);
  if (page !== "goals") tools.append(topic(editor));
  host.append(bar, tools);
  const goals = data.workflows!.views!.goals;
  const all = rows(data, editor.topic || "*");
  if (page === "goals") manage(editor, host, goals);
  else if (page === "review") review(editor, host, goals, all);
  else {
    const shown = visible(editor, all, tools);
    if (page === "board") board(editor, host, shown);
    else {
      navigate(editor, host);
      if (page === "month") month(editor, host, shown);
      else dayView(editor, host, all, shown);
    }
  }
  return title.id;
}
