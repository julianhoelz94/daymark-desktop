/** @file Compact read-only projections of suspended calendar and planning tabs. */
import type { Workspace } from "./bridge";
import { calendarDay, text } from "./labels";
import { mentionText } from "./mention-data";
import type { TabView } from "./tab-view";
import { dates, progress, rows } from "./views-data";
import { node, statuses } from "./week-controls";
import { project, today } from "./week-days";

/**
 * Use the same week and visibility rules as the full sized grid.
 * @param data - Shared committed revision.
 * @param tab - Suspended Week.
 * @param host - Secondary tab body.
 */
function week(data: Workspace, tab: TabView, host: HTMLElement): void {
  const { anchor, workdays, showClosed, showHidden } = tab.calendar;
  const board = project(data, tab.topic, anchor || today(), workdays, showClosed, showHidden);
  for (const day of board.days) {
    if (!day.cards.length) continue;
    host.append(node("h4", calendarDay(day.iso)));
    for (const card of day.cards) host.append(node("p", mentionText(data, card.task.title)));
  }
  if (board.unscheduled.length) {
    host.append(node("h4", text("weekUnscheduled", { count: board.unscheduled.length })));
    for (const row of board.unscheduled) host.append(node("p", mentionText(data, row.task.title)));
  }
}

/**
 * Goals count all their linked occurrences across topic filters.
 * @param data - Shared committed revision.
 * @param host - Goal or review preview.
 */
function goals(data: Workspace, host: HTMLElement): void {
  const records = rows(data);
  for (const goal of data.workflows?.views?.goals ?? []) {
    const ids = new Set(goal.tasks);
    const counts = progress(records.filter((row) => ids.has(row.task.id)));
    host.append(node("h4", goal.title), node("p", text("viewsProgress", counts)));
  }
}

/**
 * Show only the matching day, month, status rows, or saved goals.
 * @param data - Shared committed revision.
 * @param tab - Suspended projection.
 * @param host - Read-only secondary tab body.
 */
export function projection(data: Workspace, tab: TabView, host: HTMLElement): void {
  if (tab.view === "week") return week(data, tab, host);
  if (tab.view === "goals" || tab.view === "review") return goals(data, host);
  if (tab.view === "new-meeting" || tab.view === "new-task") return;
  const { showClosed, showHidden, anchor } = tab.calendar;
  const items = rows(data, tab.topic).filter(
    (row) => (showClosed || !row.closed) && (showHidden || !row.hidden),
  );
  if (tab.view === "board") {
    for (const row of items)
      host.append(node("p", text(statuses[row.status]) + " · " + mentionText(data, row.task.title)));
    return;
  }
  const prefix = (anchor || today()).slice(0, tab.view === "month" ? 7 : 10);
  const groups = dates(items);
  for (const day of [...groups.keys()].sort()) {
    if (!day.startsWith(prefix)) continue;
    host.append(node("h4", calendarDay(day)));
    for (const row of groups.get(day)!) host.append(node("p", mentionText(data, row.task.title)));
  }
}
