/** @file A Monday-first month. Zoom changes row heights without changing dates or selection. */
import type { Editor } from "./editor";
import { calendarDay, text } from "./labels";
import { icon } from "./symbol";
import { button, node } from "./week-controls";
import { card, roles } from "./views-card";
import { dates, monthGrid, type Row } from "./views-data";

const weekdays = ["weekMon", "weekTue", "weekWed", "weekThu", "weekFri", "weekSat", "weekSun"] as const;

// Keep detail disclosure separate from the durable selected occurrence used by Week.
const expanded = new WeakMap<Editor["calendar"], string>();

/** One task can have several occurrences on one day or be planned for multiple days.
 * @param day - Calendar date.
 * @param occurrence - Exact selected occurrence.
 * @returns Stable focus anchor.
 */
function anchorId(day: string, occurrence: string): string {
  return "views-item-" + day + "-" + occurrence;
}

/** Dismiss the inline panel without changing the selected occurrence or date.
 * @param editor - Active workspace.
 * @param origin - Calendar item which opened the panel.
 */
function dismiss(editor: Editor, origin: string): void {
  expanded.delete(editor.calendar);
  editor.paint(origin);
}

/**
 * Preserve the date and occurrence when exposing its full set of actions.
 * @param editor - Active tab.
 * @param row - Selected occurrence.
 * @param day - Date where this instance is displayed.
 * @returns A keyboard target representing both plan and deadline when needed.
 */
function item(editor: Editor, row: Row, day: string): HTMLButtonElement {
  const id = anchorId(day, row.occurrence.id);
  const showing = expanded.get(editor.calendar) === id;
  const entry = button("", () => {
    if (showing) return dismiss(editor, id);
    expanded.set(editor.calendar, id);
    editor.calendar.anchor = day;
    editor.calendar.occurrence = row.occurrence.id;
    editor.paint("views-selection");
  });
  entry.id = id;
  entry.className = "views-month-item";
  entry.setAttribute("aria-expanded", String(showing));
  if (showing) entry.setAttribute("aria-controls", "views-selection");
  entry.dataset.id = row.task.id;
  entry.dataset.occurrence = row.occurrence.id;
  const selected = editor.calendar.anchor === day && editor.calendar.occurrence === row.occurrence.id;
  entry.setAttribute("aria-pressed", String(selected));
  entry.title = text("viewsSelect", { title: row.task.title, date: calendarDay(day) });
  entry.append(node("strong", row.task.title), roles(row, day));
  return entry;
}

/**
 * Build a date cell or the padding at the edges of a calendar month.
 * @param editor - Current workspace.
 * @param day - Valid calendar day or empty padding.
 * @param records - Visible assignments, each occurrence at most once.
 * @returns Cell with a date selector and reachable cards.
 */
function dayCell(editor: Editor, day: string, records: Row[]): HTMLElement {
  const cell = node("section", "", "views-cell");
  if (!day) return cell;
  const current = day === editor.calendar.anchor;
  cell.dataset.day = day;
  const choose = button(
    String(Number(day.slice(-2))),
    () => {
      expanded.delete(editor.calendar);
      editor.calendar.anchor = day;
      editor.calendar.occurrence = undefined;
      editor.paint("views-day-" + day);
    },
    "views-day-" + day,
  );
  choose.setAttribute("aria-label", text("viewsDate", { date: calendarDay(day) }));
  choose.setAttribute("aria-pressed", String(current));
  const list = node("div", "", "views-day-list");
  for (const record of records) list.append(item(editor, record, day));
  cell.append(choose, list);
  return cell;
}

/**
 * Offer three fixed row heights without changing column widths or the anchor.
 * @param editor - Active tab.
 * @param host - Calendar controls.
 * @returns Current row-height level.
 */
function zoom(editor: Editor, host: HTMLElement): number {
  const level = editor.calendar.monthZoom ?? 2;
  for (const amount of [-1, 1]) {
    const id = amount < 0 ? "views-less" : "views-more";
    const control = button(
      text(amount < 0 ? "viewsZoomOut" : "viewsZoomIn"),
      () => {
        editor.calendar.monthZoom = level + amount;
        editor.paint("views-day-" + editor.calendar.anchor);
      },
      id,
    );
    icon(control, amount < 0 ? "M5 12h14" : "M5 12h14M12 5v14");
    control.disabled = level + amount < 1 || level + amount > 3;
    host.append(control);
  }
  return level;
}

/** Insert the selected card directly beneath its week without displacing earlier dates.
 * @param editor - Active tab.
 * @param record - Chosen task.
 * @param origin - Exact task button ID.
 * @param host - Active view handling keyboard dismissal.
 * @returns Compact, keyboard-focusable task details.
 */
function detail(editor: Editor, record: Row, origin: string, host: HTMLElement): HTMLElement {
  const preview = card(editor, record);
  preview.id = "views-selection";
  preview.setAttribute("role", "region");
  preview.setAttribute("aria-label", record.task.title);
  preview.tabIndex = -1;
  const close = button(text("viewsDismiss"), () => dismiss(editor, origin), "views-dismiss");
  icon(close, "M6 6l12 12M6 18L18 6");
  preview.prepend(close);
  host.onkeydown = (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    dismiss(editor, origin);
  };
  return preview;
}

/**
 * All seven weekdays remain present. A selected record exposes the shared dense-card commands.
 * @param editor - Editor owning the shared Week and Month selection.
 * @param host - Views page.
 * @param records - Matching occurrences, with status and task visibility applied.
 * @param tools - Shared compact navigation strip.
 */
export function month(editor: Editor, host: HTMLElement, records: Row[], tools: HTMLElement): void {
  const { anchor, occurrence } = editor.calendar;
  const grouped = dates(records);
  const controls = node("div", "", "views-scale");
  const heading = new Intl.DateTimeFormat(document.documentElement.lang || "en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  tools.querySelector("h2")!.textContent = heading.format(Date.parse(anchor));
  const grid = node("div", "", "views-month");
  grid.dataset.zoom = String(zoom(editor, controls));
  tools.append(controls);
  const selected = grouped.get(anchor)?.find((r) => r.occurrence.id === occurrence);
  const origin = anchorId(anchor, occurrence ?? "");
  const showing = expanded.get(editor.calendar) === origin && selected;
  if (!showing) expanded.delete(editor.calendar);
  for (const day of weekdays) grid.append(node("strong", text(day), "views-weekday"));
  const days = monthGrid(anchor).days;
  const end = Math.floor(days.indexOf(anchor) / 7) * 7 + 6;
  for (const [index, day] of days.entries()) {
    grid.append(dayCell(editor, day, grouped.get(day) ?? []));
    if (index === end && showing) grid.append(detail(editor, showing, origin, host));
  }
  const frame = node("div", "", "views-scroll");
  frame.append(grid);
  host.append(frame);
}
