/** @file A Monday-first month. Zoom changes row heights without changing dates or selection. */
import type { Editor } from "./editor";
import { calendarDay, text } from "./labels";
import { button, node } from "./week-controls";
import { card, roles } from "./views-card";
import { dates, monthGrid, type Row } from "./views-data";

const weekdays = ["weekMon", "weekTue", "weekWed", "weekThu", "weekFri", "weekSat", "weekSun"] as const;

/**
 * Preserve the date and occurrence when exposing its full set of actions.
 * @param editor - Active tab.
 * @param row - Selected occurrence.
 * @param day - Date where this instance is displayed.
 * @returns A keyboard target representing both plan and deadline when needed.
 */
function item(editor: Editor, row: Row, day: string): HTMLButtonElement {
  const entry = button("", () => {
    editor.calendar.anchor = day;
    editor.calendar.occurrence = row.occurrence.id;
    editor.paint("views-selection");
  });
  entry.className = "views-month-item";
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
    control.disabled = level + amount < 1 || level + amount > 3;
    host.append(control);
  }
  return level;
}

/**
 * All seven weekdays remain present. A selected record exposes the shared dense-card commands.
 * @param editor - Editor owning the shared Week and Month selection.
 * @param host - Views page.
 * @param records - Matching occurrences, with status and task visibility applied.
 */
export function month(editor: Editor, host: HTMLElement, records: Row[]): void {
  const { anchor, occurrence } = editor.calendar;
  const grouped = dates(records);
  const controls = node("div", "", "views-tools");
  const heading = new Intl.DateTimeFormat(document.documentElement.lang || "en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  controls.append(node("h3", heading.format(Date.parse(anchor))));
  const grid = node("div", "", "views-month");
  grid.dataset.zoom = String(zoom(editor, controls));
  host.append(controls);
  const selected = grouped.get(anchor)?.find((r) => r.occurrence.id === occurrence);
  if (selected) {
    const preview = card(editor, selected);
    preview.id = "views-selection";
    preview.tabIndex = -1;
    host.append(preview);
  }
  for (const day of weekdays) grid.append(node("strong", text(day), "views-weekday"));
  for (const day of monthGrid(anchor).days) grid.append(dayCell(editor, day, grouped.get(day) ?? []));
  const frame = node("div", "", "views-scroll");
  frame.append(grid);
  host.append(frame);
}
