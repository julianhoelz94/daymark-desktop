/** @file A Monday-first planning board for one topic or the combined view. */
import type { Editor } from "./editor";
import { isoDay } from "./date-field";
import { element, run } from "./elements";
import { calendarDay, text } from "./labels";
import { button, dateForm, inputValue, node, priorities, statuses } from "./week-controls";
import { offset, project, today, type Card, type WeekItem } from "./week-days";
import { drag, cardEditor, undo } from "./week-drag";
import { glyph, icon } from "./symbol";
import { links } from "./week-edit";

export { editWeek, restorePlan } from "./week-edit";

/** Serializable tab-local selection. Only an ISO calendar date identifies the displayed week. */
export interface CalendarState {
  anchor: string;
  workdays: boolean;
  occurrence?: string;
  card?: string;
}

const weekdays = ["weekMon", "weekTue", "weekWed", "weekThu", "weekFri", "weekSat", "weekSun"] as const;

/**
 * Open the exact occurrence without inferring identity from title, topic or day.
 * @param editor - Active workspace.
 * @param item - Scheduled or unscheduled instance.
 * @param focus - Optional task field to focus.
 */
function open(editor: Editor, item: WeekItem, focus?: string): void {
  editor.calendar.occurrence = item.occurrence.id;
  editor.calendar.card = undefined;
  editor.openRecord("action", item.task.id, focus);
}

/**
 * Use the topic's name as well as color. Keep task text outside compact controls.
 * @param editor - Active workspace.
 * @param card - Exact occurrence and date.
 * @returns Wrapping card.
 */
function tile(editor: Editor, card: Card): HTMLElement {
  const { task, occurrence, topic } = card;
  const item = node("div", "", "week-card");
  item.dataset.occurrence = occurrence.id;
  item.dataset.id = task.id;
  item.dataset.day = card.day;
  item.dataset.role = card.planned ? (card.due ? "both" : "plan") : "due";
  const owner = node("small", topic.title, "week-topic");
  owner.dataset.topic = topic.id;
  if (topic.color && /^#[a-f0-9]{6}$/i.test(topic.color)) item.style.setProperty("--topic", topic.color);
  const title = button(task.title, () => open(editor, card));
  title.className = "week-title";
  title.setAttribute("aria-label", text("weekEdit", { title: task.title }));
  const roles = node("div", "", "week-roles");
  if (card.planned) roles.append(node("span", text("planned")));
  if (card.due) roles.append(node("span", text("weekDue"), "week-due"));
  item.append(owner, title, roles);
  if (card.due)
    item.append(
      node(
        "small",
        occurrence.planned.length
          ? text("weekAlso", { days: occurrence.planned.map(calendarDay).join(", ") })
          : text("unscheduled"),
      ),
    );
  const flags = [text(statuses[occurrence.status ?? task.status])];
  if (task.priority && priorities[task.priority]) flags.push(text(priorities[task.priority]));
  if (task.focus) flags.push(text("weekFocused"));
  if (occurrence.originalKey) flags.push(text("weekRepeat", { key: occurrence.originalKey }));
  roles.append(node("small", flags.join(" · "), "week-flags"));
  return item;
}

/**
 * Keep a due-only card stationary until a user explicitly plans work.
 * @param editor - Current view.
 * @param card - Distinct instance and date.
 * @param item - Card container.
 */
function actions(editor: Editor, card: Card, item: HTMLElement): void {
  const kind = text(card.planned ? "weekMove" : "weekPlan");
  const pick = button(kind, () => {
    editor.calendar.occurrence = card.occurrence.id;
    editor.calendar.card = card.day;
    editor.paint("week-card-date");
  });
  pick.className = "week-pick";
  pick.prepend(glyph("M3 9h15m-4-4 4 4-4 4m7 3H6m4-4-4 4 4 4"));
  pick.setAttribute(
    "aria-label",
    text("weekPick", { action: kind, title: card.task.title, day: calendarDay(card.day) }),
  );
  const bar = node("div", "", "week-card-controls");
  item.append(bar);
  bar.append(pick);
  const details = node("details");
  const summary = node("summary", text("weekOpenActions"));
  icon(summary, "M5 12h.2M12 12h.2M19 12h.2");
  details.append(summary);
  links(editor, card.task.id, details);
  for (const [name, id] of [
    ["deadline", "week-due"],
    ["weekStatus", "week-status"],
    ["weekPriority", "week-priority"],
    ["weekFocus", "week-focus"],
    [
      "imageDetails",
      editor.drafts.data.images?.some((image) => image.taskId === card.task.id)
        ? "week-detach"
        : "week-png",
    ],
    ["weekDelete", "week-delete"],
  ] as const) {
    const option = button(text(name), () => open(editor, card, id));
    option.className = "link";
    details.append(option);
  }
  bar.append(details);
}

/**
 * Change the visible week, leaving saved assignments untouched.
 * @param editor - Active workspace.
 * @param day - ISO target.
 */
function go(editor: Editor, day: string): void {
  editor.calendar.anchor = day;
  editor.calendar.card = undefined;
  editor.paint();
}

/**
 * Navigate with buttons, typed dates or the operating system calendar.
 * @param editor - Active workspace.
 * @param first - Monday of the current week.
 * @param last - Last visible date.
 * @returns Toolbar for filters and undo.
 */
function header(editor: Editor, first: string, last: string): HTMLElement {
  const host = element("week");
  const row = node("div", "", "week-tools");
  const heading = node("h2", calendarDay(first) + " – " + calendarDay(last));
  heading.id = "week-heading";
  heading.tabIndex = -1;
  const back = button(text("weekBack"), () => editor.chooseTopic(editor.topic), "week-back");
  const previous = offset(first, -7);
  const next = offset(first, 7);
  const prev = button(text("weekPrev"), () => go(editor, previous), "week-previous");
  const forward = button(text("weekNext"), () => go(editor, next), "week-next");
  prev.disabled = !previous;
  forward.disabled = !next;
  icon(prev, "M15 5l-7 7 7 7");
  icon(forward, "M9 5l7 7-7 7");
  const steps = node("div", "", "week-steps");
  steps.append(
    prev,
    button(text("weekToday"), () => go(editor, today()), "week-today"),
    forward,
  );
  row.append(heading, steps);
  const tools = node("div", "", "week-subhead");
  host.append(row, tools);
  const jump = dateForm(row, "week-jump", "weekJump", "weekGo", calendarDay(editor.calendar.anchor));
  jump.querySelector("label")!.className = "sr-only";
  jump.onsubmit = (event) => {
    event.preventDefault();
    return run(async () => go(editor, isoDay(inputValue("week-jump"))));
  };
  const label = node("label", "", "week-filter");
  const check = node("input");
  check.id = "week-workdays";
  check.type = "checkbox";
  check.checked = editor.calendar.workdays;
  check.onchange = () => {
    editor.calendar.workdays = check.checked;
    editor.paint("week-workdays");
  };
  label.append(check, text("weekWorkdays"));
  row.append(label, back);
  undo(editor, tools);
  return tools;
}

/**
 * Show a separate list for instances with neither a plan nor a deadline.
 * @param editor - Current view.
 * @param items - Unscheduled instances matching the topic filter.
 */
function unscheduled(editor: Editor, items: WeekItem[]): void {
  const details = node("details", "", "week-unassigned");
  details.append(node("summary", text("weekUnscheduled", { count: items.length })));
  for (const item of items) {
    const control = button(item.task.title + " · " + item.topic.title, () =>
      open(editor, item, editor.drafts.data.writable ? "week-add" : undefined),
    );
    control.dataset.occurrence = item.occurrence.id;
    details.append(control);
  }
  element("week").append(details);
}

/**
 * Render only visible columns, giving every day its own drop region.
 * @param editor - Current view.
 * @param board - Projected calendar.
 * @param grid - Scrollable column container.
 * @param controls - Local drag state.
 */
function columns(
  editor: Editor,
  board: ReturnType<typeof project>,
  grid: HTMLElement,
  controls: ReturnType<typeof drag>,
): void {
  for (const [index, day] of board.days.entries()) {
    const column = node("section", "", "week-column");
    column.dataset.day = day.iso;
    const label = node("h3", text(weekdays[index]));
    const date = node("time", calendarDay(day.iso), "sr-only");
    date.dateTime = day.iso;
    const number = node("span", day.iso.slice(-2));
    number.setAttribute("aria-hidden", "true");
    label.title = calendarDay(day.iso);
    label.prepend(number);
    label.append(date);
    column.append(label);
    if (day.iso === today()) column.setAttribute("aria-current", "date");
    if (editor.drafts.data.writable) controls.drop(column, day.iso);
    for (const card of day.cards) {
      const item = tile(editor, card);
      if (editor.drafts.data.writable) {
        actions(editor, card, item);
        if (card.planned) controls.start(item, card);
      }
      column.append(item);
    }
    grid.append(column);
  }
}

/**
 * Build a fresh board for one tab. Read-only previews can navigate without changing data.
 * @param editor - Active repository and current filter.
 * @returns Focus target for navigation.
 */
export function week(editor: Editor): string {
  const host = element("week");
  host.hidden = false;
  try {
    editor.calendar.anchor = isoDay(editor.calendar.anchor || today());
  } catch {
    editor.calendar.anchor = today();
  }
  const { data } = editor.drafts;
  const board = project(data, editor.topic, editor.calendar.anchor, editor.calendar.workdays);
  const first = board.days[0].iso;
  const tools = header(editor, first, board.days.at(-1)!.iso);
  const owner = data.topics.find((topic) => topic.id === editor.topic)?.title ?? text("weekAll");
  const summary = node(
    "p",
    owner +
      " · " +
      text("weekCounts", { cards: board.cards, planned: board.planned, deadlines: board.deadlines }),
    "week-counts",
  );
  if (board.hidden) summary.append(" · " + text("weekHidden", { count: board.hidden }));
  const panel = node("div");
  const grid = node("div", "", "week-grid");
  grid.id = "week-grid";
  grid.tabIndex = 0;
  grid.setAttribute("role", "region");
  grid.setAttribute("aria-labelledby", "week-heading");
  tools.prepend(summary);
  host.append(panel, grid);
  const pager = node("div", "", "week-scroll");
  const earlier = button(
    text("earlierDays"),
    () => {
      grid.scrollLeft -= grid.clientWidth;
    },
    "week-earlier",
  );
  const later = button(
    text("laterDays"),
    () => {
      grid.scrollLeft += grid.clientWidth;
    },
    "week-later",
  );
  icon(earlier, "M19 12H5m6-6-6 6 6 6");
  icon(later, "M5 12h14m-6-6 6 6-6 6");
  pager.append(earlier, later);
  tools.append(pager);
  const controls = drag(editor);
  const next = offset(first, 7);
  if (data.writable && next) {
    const monday = node("span", text("weekNextMonday", { day: calendarDay(next) }), "week-next-day");
    monday.id = "week-next-monday";
    controls.drop(monday, next);
    tools.append(monday);
  }
  const selected = board.days.find((day) => day.iso === editor.calendar.card);
  if (data.writable && selected) cardEditor(editor, selected.cards, panel);
  columns(editor, board, grid, controls);
  unscheduled(editor, board.unscheduled);
  return "week-heading";
}
