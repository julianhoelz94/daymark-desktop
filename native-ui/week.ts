/** @file A Monday-first planning board for one topic or the combined view. */
import { mentionText } from "./mention-data";
import type { Editor } from "./editor";
import { isoDay } from "./date-field";
import { element } from "./elements";
import { calendarDay, text } from "./labels";
import { button, node, priorities, shortDate, statuses } from "./week-controls";
import { header, offerTask, tint } from "./week-header";
import { offset, project, today, type Card, type WeekItem } from "./week-days";
import { paging, mondayHint } from "./week-paging";
import { drag, cardEditor } from "./week-drag";
import { glyph, icon } from "./symbol";
import { bindTaskMenu, setStatus } from "./taskflow-control";
import { meetingLinks } from "./planner-links";
import { links } from "./week-edit";

export { editWeek, restorePlan } from "./week-edit";

/** Serializable tab-local selection. Only an ISO calendar date identifies the displayed week. */
export interface CalendarState {
  anchor: string;
  workdays: boolean;
  occurrence?: string;
  card?: string;
  showClosed?: boolean;
  showHidden?: boolean;
  monthZoom?: number;
}

const weekdays = ["weekMon", "weekTue", "weekWed", "weekThu", "weekFri", "weekSat", "weekSun"] as const;
const calendar = "M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2";
const flag = "M5 21V4m0 1q4-3 8 0t7 0v9q-3 2-7 0t-8 0";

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
  if (editor.calendar.occurrence === occurrence.id && editor.calendar.anchor === card.day)
    item.dataset.current = "true";
  item.dataset.role = card.planned ? (card.due ? "both" : "plan") : "due";
  const owner = node("small", topic.title, "week-topic");
  owner.dataset.topic = topic.id;
  tint(item, topic);
  const title = button(mentionText(editor.drafts.data, task.title), () => open(editor, card));
  title.className = "week-title";
  title.setAttribute(
    "aria-label",
    text("weekEdit", { title: mentionText(editor.drafts.data, task.title) }),
  );
  const roles = node("div", "", "week-roles");
  if (card.planned) roles.append(node("span", text("planned"), card.due ? "week-plan" : "sr-only"));
  if (card.due) {
    const due = node("span", text("weekDue"), "week-due");
    due.prepend(glyph(flag));
    due.title = text("weekDueDate", { day: calendarDay(card.day) });
    roles.append(due);
  }
  const meta = node("div", "", "week-meta");
  meta.append(owner, roles);
  item.append(title, meta);
  appendDates(meta, card, editor.drafts.data.writable);
  appendStatus(item, card);
  if (editor.drafts.data.workflows?.planner) meetingLinks(editor, card, meta, card.day);
  return item;
}

/** Keep plans distinct from deadlines when an occurrence appears on multiple days.
 * @param item - Metadata row carrying the secondary date.
 * @param card - Projected occurrence and its visible day.
 * @param compact - Full plan dates are also available through the card menu.
 */
function appendDates(item: HTMLElement, card: Card, compact: boolean): void {
  const { occurrence } = card;
  if (card.due) {
    const days = occurrence.planned;
    const plan = days.length === 1 ? shortDate(days[0], card.day) : days.map(calendarDay).join(", ");
    const plans = node(
      "small",
      plan ? text("weekAlso", { days: plan }) : text("unscheduled"),
      compact ? "week-plans sr-only" : "week-plans",
    );
    plans.title = days.map(calendarDay).join(", ");
    item.append(plans);
  } else if (occurrence.due) {
    const date = shortDate(occurrence.due, card.day);
    const deadline = node("time", date, "week-deadline");
    deadline.prepend(glyph(flag));
    deadline.setAttribute("aria-label", text("weekDueDate", { day: calendarDay(occurrence.due) }));
    deadline.dateTime = occurrence.due;
    deadline.title = text("weekKeepsDeadline", { day: calendarDay(occurrence.due) });
    item.append(deadline);
  }
}

/**
 * Show complete dates and meeting information for the exact instance behind a compact card.
 * @param editor - Current workspace.
 * @param card - Task on the chosen date.
 * @param panel - Context panel shared by right click, keyboard and the ellipsis.
 */
function information(editor: Editor, card: Card, panel: HTMLDialogElement): void {
  const { occurrence, topic } = card;
  const info = node("div", "", "week-info");
  tint(info, topic);
  info.append(node("strong", topic.title));
  const days = occurrence.planned.map(calendarDay).join(", ");
  info.append(node("span", days ? text("weekAlso", { days }) : text("unscheduled")));
  if (occurrence.due)
    info.append(node("span", text("weekDueDate", { day: calendarDay(occurrence.due) })));
  if (editor.drafts.data.workflows?.planner) meetingLinks(editor, card, info, card.day);
  panel.append(info);
}

/**
 * Distinguish series, flags and completion while keeping default status unobtrusive.
 * @param item - Card for one occurrence.
 * @param card - Task metadata and the occurrence status.
 */
function appendStatus(item: HTMLElement, { task, occurrence }: Card): void {
  const state = occurrence.status ?? task.status;
  item.dataset.status = state;
  const flags = [text(statuses[state])];
  if (task.priority && priorities[task.priority]) flags.push(text(priorities[task.priority]));
  if (task.focus) flags.push(text("weekFocused"));
  if (occurrence.originalKey) flags.push(text("weekRepeat", { key: occurrence.originalKey }));
  item.append(
    node(
      "small",
      flags.join(" · "),
      state === "todo" && flags.length === 1 ? "week-flags sr-only" : "week-flags",
    ),
  );
}

/**
 * Keep a due-only card stationary until a user explicitly plans work.
 * @param editor - Current view.
 * @param card - Distinct instance and date.
 * @param item - Card container.
 */
function actions(editor: Editor, card: Card, item: HTMLElement): void {
  const kind = text(card.planned ? "weekMove" : "weekPlan");
  const pick = button("", () => {
    editor.calendar.occurrence = card.occurrence.id;
    editor.calendar.card = card.day;
    editor.paint("week-card-date");
  });
  pick.className = "week-pick";
  const deadline = card.occurrence.due
    ? " · " + text("weekKeepsDeadline", { day: calendarDay(card.occurrence.due) })
    : "";
  pick.title = kind + deadline;
  pick.append(glyph(calendar), node("span", kind, card.planned ? "sr-only" : ""));
  pick.setAttribute(
    "aria-label",
    text("weekPick", {
      action: kind,
      title: mentionText(editor.drafts.data, card.task.title),
      day: calendarDay(card.day),
    }) + deadline,
  );
  const bar = node("div", "", "week-card-controls");
  item.append(bar);
  item.prepend(completion(editor, card));
  bar.append(pick);
  const details = node("details");
  const summary = node("summary", text("weekOpenActions"));
  icon(summary, "M5 12h.2M12 12h.2M19 12h.2");
  details.append(summary);
  if (!editor.drafts.data.workflows?.planner) links(editor, card.task.id, details);
  const related = details.querySelector("button");
  if (related) {
    const jump = button(related.textContent!, () => related.click());
    icon(jump, "M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4");
    bar.insertBefore(jump, pick);
  }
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
  bindTaskMenu(editor, item, card.occurrence, (panel) => information(editor, card, panel));
}

/**
 * Change only the selected occurrence's completion status and return focus to its card.
 * @param editor - Current tab.
 * @param card - Matching instance and visible day.
 * @returns One named toggle with keyboard support.
 */
function completion(editor: Editor, card: Card): HTMLButtonElement {
  const { occurrence, task } = card;
  const done = (occurrence.status ?? task.status) === "completed";
  const id = "week-complete-" + occurrence.id + "-" + card.day;
  const label = text(done ? "weekReopen" : "weekMarkDone", {
    title: mentionText(editor.drafts.data, task.title),
  });
  const toggle = button(label, () => setStatus(editor, occurrence, done ? "todo" : "completed", id), id);
  toggle.className = "week-complete";
  toggle.setAttribute("aria-pressed", String(done));
  icon(toggle, done ? "M5 12l5 5 9-10" : "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0");
  return toggle;
}

/**
 * Show a separate list for instances with neither a plan nor a deadline.
 * @param editor - Current view.
 * @param items - Unscheduled instances matching the topic filter.
 */
function unscheduled(editor: Editor, items: WeekItem[]): void {
  const area = node("div", "", "week-loose");
  const details = node("details", "", "week-unassigned");
  details.open = true;
  details.append(node("summary", text("weekUnscheduled", { count: items.length })));
  const list = node("div", "", "week-stack");
  for (const item of items) {
    const control = button("", () =>
      open(editor, item, editor.drafts.data.writable ? "week-add" : undefined),
    );
    control.dataset.occurrence = item.occurrence.id;
    tint(control, item.topic);
    control.append(
      node("span", mentionText(editor.drafts.data, item.task.title), "week-loose-title"),
      node("span", item.topic.title, "week-topic"),
      glyph(calendar),
    );
    list.append(control);
  }
  details.append(list);
  area.append(details);
  offerTask(editor, area);
  element("week").append(area);
}

/**
 * Build a date selector tied to the same calendar anchor as the sidebar.
 * @param editor - Current calendar editor.
 * @param iso - Date of the column.
 * @param index - Day index starting at zero for Monday.
 * @returns Named day column with its optional new task control.
 */
function dayColumn(editor: Editor, iso: string, index: number): HTMLElement {
  const column = node("section", "", "week-column");
  column.dataset.day = iso;
  const dayHead = node("div", "", "week-dayhead");
  const label = node("h3");
  const weekday = text(weekdays[index]);
  const short = node("span", weekday.slice(0, 3), "week-dayname");
  short.setAttribute("aria-hidden", "true");
  const date = node("time", calendarDay(iso), "sr-only");
  date.dateTime = iso;
  const number = node("span", String(Number(iso.slice(-2))), "week-numeral");
  number.setAttribute("aria-hidden", "true");
  const key = "week-select-" + iso;
  const pick = button(
    "",
    () => {
      editor.calendar.anchor = iso;
      editor.calendar.card = undefined;
      editor.paint(key);
    },
    key,
  );
  pick.className = "week-select";
  pick.title = calendarDay(iso);
  pick.setAttribute("aria-pressed", String(iso === editor.calendar.anchor));
  pick.append(short, number, node("span", weekday + " ", "sr-only"), date);
  label.append(pick);
  dayHead.append(label);
  offerTask(editor, dayHead, iso);
  column.append(dayHead);
  if (iso === today()) column.setAttribute("aria-current", "date");
  if (iso === editor.calendar.anchor) column.classList.add("week-selected");
  return column;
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
    const column = dayColumn(editor, day.iso, index);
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
  const board = project(
    data,
    editor.topic,
    editor.calendar.anchor,
    editor.calendar.workdays,
    editor.calendar.showClosed,
    editor.calendar.showHidden,
  );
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
  tools.querySelector(".week-filter-panel")!.append(summary);
  if (board.hidden)
    tools.prepend(node("span", text("weekHidden", { count: board.hidden }), "week-hidden"));
  host.append(panel, grid);
  const controls = drag(editor);
  const next = offset(first, 7);
  if (data.writable && next) {
    const monday = node("span", text("weekNextMonday", { day: calendarDay(next) }), "week-next-day");
    monday.id = "week-next-monday";
    controls.drop(monday, next);
    mondayHint(grid, tools, monday);
  }
  const selected = board.days.find((day) => day.iso === editor.calendar.card);
  if (data.writable && selected) cardEditor(editor, selected.cards, panel);
  columns(editor, board, grid, controls);
  paging(grid, tools);
  unscheduled(editor, board.unscheduled);
  return "week-heading";
}
