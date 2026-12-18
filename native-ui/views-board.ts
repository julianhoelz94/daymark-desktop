/** @file Status board and Today share the same open-work and subtask visibility settings. */
import type { Editor } from "./editor";
import { calendarDay, text } from "./labels";
import { node, statuses } from "./week-controls";
import { card } from "./views-card";
import { daily, type Row } from "./views-data";

/**
 * Add a native, keyboard-operable display preference.
 * @param host - Filters in this tab.
 * @param name - Localized checkbox caption.
 * @param short - Compact visible label.
 * @param checked - Current setting.
 * @param update - Callback for the next value.
 */
function toggle(
  host: HTMLElement,
  name: string,
  short: string,
  checked: boolean,
  update: (value: boolean) => void,
): void {
  const label = node("label");
  const box = node("input");
  box.type = "checkbox";
  box.checked = checked;
  box.onchange = () => update(box.checked);
  box.setAttribute("aria-label", name);
  label.title = name;
  label.append(box, short);
  host.append(label);
}

/**
 * Apply the same two filters to Board, Today and Month, after computing the workload census.
 * @param editor - Tab owning the settings.
 * @param records - Topic-matched occurrences with all statuses.
 * @param host - Header control group.
 * @returns Rows eligible for display.
 */
export function visible(editor: Editor, records: Row[], host: HTMLElement): Row[] {
  const closed = Boolean(editor.calendar.showClosed);
  toggle(host, text("viewsClosed"), text("viewsClosedShort"), closed, (value) => {
    editor.calendar.showClosed = value;
    editor.paint();
  });
  const scope = records.filter((row) => closed || !row.closed);
  const count = scope.filter((row) => row.hidden).length;
  if (count)
    toggle(
      host,
      text("viewsHidden", { count }),
      text("viewsHiddenShort", { count }),
      Boolean(editor.calendar.showHidden),
      (value) => {
        editor.calendar.showHidden = value;
        editor.paint();
      },
    );
  return scope.filter((row) => !row.hidden || editor.calendar.showHidden);
}

/**
 * Show explicit status columns. Missing deadlines follow dated work within each column.
 * @param editor - Active tab.
 * @param host - Main page.
 * @param records - Already filtered and sorted rows.
 */
export function board(editor: Editor, host: HTMLElement, records: Row[]): void {
  const lanes = node("div", "", "views-board");
  const names = ["todo", "in_progress", "waiting", "completed", "not_relevant"] as const;
  for (const state of names.slice(0, editor.calendar.showClosed ? 5 : 3)) {
    const column = node("section", "", "views-lane");
    column.dataset.state = state;
    const items = records.filter((r) => r.status === state);
    const name = node("h3", text(statuses[state]));
    name.append(node("span", String(items.length), "views-count"));
    column.append(name);
    for (const item of items) column.append(card(editor, item));
    lanes.append(column);
  }
  host.append(lanes);
  if (!records.length) host.append(node("p", text("viewsNoTasks"), "views-hint"));
}

/**
 * Report the complete open workload, then show matching cards with optional closed items.
 * @param editor - Tab selecting a calendar day.
 * @param host - Main page.
 * @param all - Topic-matched records, including hidden children.
 * @param shown - Visible cards under the same topic filter.
 */
export function dayView(editor: Editor, host: HTMLElement, all: Row[], shown: Row[]): void {
  const date = editor.calendar.anchor;
  const title = host.querySelector("h2")!;
  title.textContent = new Intl.DateTimeFormat(document.documentElement.lang || "en", {
    weekday: "long",
    timeZone: "UTC",
  }).format(Date.parse(date));
  const { open, planned, due, minutes, missing, overdue } = daily(all, date);
  const summary = node("div", "", "views-census");
  summary.append(
    node("strong", calendarDay(date)),
    node("span", text("viewsDaily", { open, planned, due })),
    node("span", text("viewsWorkload", { minutes, missing })),
    node("span", text("viewsOverdue", { count: overdue })),
  );
  const list = node("div", "", "views-grid");
  for (const record of daily(shown, date).items) list.append(card(editor, record));
  if (!list.childElementCount) list.append(node("p", text("viewsNoWork"), "views-hint"));
  host.append(summary, list);
}
