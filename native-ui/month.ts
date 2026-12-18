/** @file A Monday-first sidebar calendar. Paging moves only the calendar until a date is activated. */
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { element } from "./elements";
import { calendarDay, text } from "./labels";
import { icon } from "./symbol";
import { button, node } from "./week-controls";
import { offset, today } from "./week-days";

const names = [
  "monthJanuary",
  "monthFebruary",
  "monthMarch",
  "monthApril",
  "monthMay",
  "monthJune",
  "monthJuly",
  "monthAugust",
  "monthSeptember",
  "monthOctober",
  "monthNovember",
  "monthDecember",
] as const;
const days = ["weekMon", "weekTue", "weekWed", "weekThu", "weekFri", "weekSat", "weekSun"] as const;
const calendar =
  "M6 4h12a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM8 2v4m8-4v4M3 10h18M8 14h.1m3.9 0h.1m3.9 0h.1M8 17h.1m3.9 0h.1";

/** Two independent counts for a calendar day. */
interface Marks {
  planned: number;
  due: number;
}

/** State scoped to the current editor paint, including an isolated backup preview. */
interface View {
  editor: Editor;
  selected: string;
  today: string;
  marks: Map<string, Marks>;
}

/**
 * Count distinct assignments in the same topic filter as Week. Occurrence status
 * overrides the task's first status on a recurring task.
 * @param editor - Active workspace and filter.
 * @returns Counts by ISO date for the lifetime of this snapshot.
 */
function counts(editor: Editor): Map<string, Marks> {
  const { data } = editor.drafts;
  const visible = new Set(
    data.topics
      .filter((t) => (editor.topic === "*" ? !t.archived : t.id === editor.topic))
      .map((t) => t.id),
  );
  const tasks = new Map(data.tasks.filter((t) => visible.has(t.topicId)).map((t) => [t.id, t.status]));
  const marks = new Map<string, Marks>();
  /**
   * Count one role without consuming the other.
   * @param date - Planned day or deadline.
   * @param role - Calendar role for this occurrence.
   */
  function add(date: string, role: keyof Marks): void {
    const value = marks.get(date) ?? { planned: 0, due: 0 };
    value[role]++;
    marks.set(date, value);
  }
  for (const entry of data.occurrences) {
    const task = tasks.get(entry.taskId);
    if (!task) continue;
    const status = entry.status ?? task;
    if (status === "completed" || status === "not_relevant") continue;
    for (const date of new Set(entry.planned)) add(date, "planned");
    if (entry.due) add(entry.due, "due");
  }
  return marks;
}

/**
 * Resolve the actual saved date. An invalid restored tab must still open safely.
 * @param editor - Active tab context.
 * @param fallback - Local today.
 * @returns A validated ISO day.
 */
function selection(editor: Editor, fallback: string): string {
  let anchor: string | null | undefined;
  if (editor.view === "week") anchor = editor.calendar.anchor;
  if (editor.view === "meeting")
    anchor = editor.drafts.data.meetings.find((m) => m.id === editor.selected)?.day;
  try {
    return isoDay(anchor || fallback);
  } catch {
    return fallback;
  }
}

/**
 * Count Gregorian weekdays without a time-zone or locale conversion.
 * @param date - ISO day.
 * @returns Zero for Monday through six for Sunday.
 */
function weekday(date: string): number {
  return (new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7;
}

/**
 * Resolve the last day number even for leap years and years below 100.
 * @param day - Any ISO date in the target month.
 * @returns Last valid day number.
 */
function lengthOfMonth(day: string): number {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.getUTCDate();
}

/**
 * Move one month while keeping the day number when possible.
 * @param day - Focused date.
 * @param direction - One month forward or backward.
 * @returns Target ISO day, or empty at the supported calendar limits.
 */
function adjacent(day: string, direction: number): string {
  const first = day.slice(0, 8) + "01";
  const target = offset(first, direction === 1 ? lengthOfMonth(first) : -1);
  if (!target) return "";
  return offset(target.slice(0, 8) + "01", Math.min(Number(day.slice(8)), lengthOfMonth(target)) - 1);
}

/**
 * Use the selected day as Week's anchor. Reveal weekend columns when selected.
 * @param editor - Current tab, also navigable in read-only mode.
 * @param day - Exact chosen date.
 */
function openWeek(editor: Editor, day: string): void {
  if (editor.saveBeforeNavigation?.(() => openWeek(editor, day))) return;
  editor.calendar.anchor = day;
  editor.calendar.card = undefined;
  if (weekday(day) > 4) editor.calendar.workdays = false;
  editor.show("week", "", "week-select-" + day);
}

/**
 * Draw the localized month label and accessible icon commands.
 * @param view - Snapshot and tab.
 * @param first - First date of the displayed month.
 * @returns Header with unavailable boundary controls disabled.
 */
function header(view: View, first: string): HTMLElement {
  const row = node("div", "", "fm-header");
  const title = node("span", text(names[Number(first.slice(5, 7)) - 1]) + " ", "fm-label");
  title.setAttribute("aria-live", "polite");
  title.append(node("span", first.slice(0, 4), "fm-year"));
  const home = button(text("monthToday"), () => openWeek(view.editor, view.today), "month-today");
  icon(home, calendar);
  row.append(title, home);
  for (const [id, key, direction, path] of [
    ["month-prev", "monthPrevious", -1, "M15 5l-7 7 7 7"],
    ["month-next", "monthNext", 1, "M9 5l7 7-7 7"],
  ] as const) {
    const target = adjacent(first, direction);
    const command = button(
      text(key),
      () => {
        const page = [view.selected, view.today, target].find((date) =>
          date.startsWith(target.slice(0, 7)),
        )!;
        paint(view, page);
        const next = element<HTMLButtonElement>(id);
        (next.disabled ? element("month-today") : next).focus();
      },
      id,
    );
    command.disabled = !target;
    icon(command, path);
    row.append(command);
  }
  return row;
}

/**
 * Supply full dates and both role counts without relying on color for meaning.
 * @param view - Current workspace projection.
 * @param date - Exact day.
 * @param focus - Single tab stop in the grid.
 * @returns Native date button, or an inert space outside years 1 through 9999.
 */
function cell(view: View, date: string, focus: string): HTMLElement {
  if (!date) return node("span");
  const day = button("", () => openWeek(view.editor, date));
  day.className = "fm-date";
  day.dataset.date = date;
  day.tabIndex = date === focus ? 0 : -1;
  day.setAttribute("aria-pressed", String(date === view.selected));
  if (date === view.today) day.setAttribute("aria-current", "date");
  if (date.slice(0, 7) !== focus.slice(0, 7)) day.classList.add("fm-outside");
  const labels = [text(days[weekday(date)]) + ", " + calendarDay(date)];
  const dots = node("span", "", "fm-indicators");
  dots.setAttribute("aria-hidden", "true");
  const counts = view.marks.get(date);
  if (counts?.planned) {
    labels.push(text("monthPlanned", { count: counts.planned }));
    dots.append(node("i", "", "fm-plan"));
  }
  if (counts?.due) {
    labels.push(text("monthDue", { count: counts.due }));
    dots.append(node("i", "", "fm-due"));
  }
  day.append(node("span", String(Number(date.slice(8))), "fm-number"), dots);
  day.title = labels.join(" · ");
  day.setAttribute("aria-label", day.title + " · " + text("weekShow"));
  day.onkeydown = (event) => move(event, view, date);
  return day;
}

/**
 * Keep one roving tab stop across months. Enter and Space retain native activation.
 * @param event - Keyboard input at a specific date.
 * @param view - Active editor state.
 * @param date - Currently focused ISO day.
 */
function move(event: KeyboardEvent, view: View, date: string): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowDown: 7,
    ArrowUp: -7,
    Home: -weekday(date),
    End: 6 - weekday(date),
  };
  const key = event.key;
  let next: string;
  if (key === "PageUp" || key === "PageDown") next = adjacent(date, key === "PageUp" ? -1 : 1);
  else if (Object.hasOwn(steps, key)) next = offset(date, steps[key]);
  else return;
  event.preventDefault();
  if (!next) return;
  paint(view, next);
  element("month")
    .querySelector<HTMLButtonElement>('[data-date="' + next + '"]')!
    .focus();
}

/**
 * Render complete Monday-first weeks including days in adjacent months.
 * @param view - Committed snapshot and current selection.
 * @param page - Date within the desired month.
 */
function paint(view: View, page: string): void {
  const host = element("month");
  const prefix = page.slice(0, 8);
  const first = prefix + "01";
  const firstIndex = weekday(first);
  const rows = Math.ceil((firstIndex + lengthOfMonth(first)) / 7);
  const headings = node("div", "", "fm-weekdays");
  headings.setAttribute("aria-hidden", "true");
  for (const key of days) headings.append(node("span", text(key)[0]));
  const toolbar = header(view, first);
  const group = node("div", "", rows === 6 ? "fm-six" : "fm-dates");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", toolbar.textContent + " · " + text("monthKeyboard"));
  for (let week = 0; week < rows; week++) {
    const row = node("div", "", "fm-row");
    for (let i = 0; i < 7; i++) {
      const iso = offset(first, week * 7 + i - firstIndex);
      if (iso === view.selected) row.classList.add("fm-current");
      row.append(cell(view, iso, page));
    }
    group.append(row);
  }
  host.replaceChildren(toolbar, headings, group);
}

/**
 * Mount a sidebar calendar scoped to this editor, without changing its drafts or data.
 * @param editor - Active tab or read-only preview.
 */
export function month(editor: Editor): void {
  const local = today();
  const selected = selection(editor, local);
  paint({ editor, selected, today: local, marks: counts(editor) }, selected);
}
