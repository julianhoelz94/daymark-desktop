/** @file Inspect repository-wide goal progress and filter the work contributing to it. */
import type { Editor } from "./editor";
import { calendarDay, text } from "./labels";
import { button, node, statuses } from "./week-controls";
import { progress, rows, type Goal, type Row } from "./views-data";
import { card } from "./views-card";

/**
 * Present numerical counts even when every linked task is retired.
 * @param records - All relevant occurrences.
 * @returns Progress including a separate count of not-relevant outcomes.
 */
function tally(records: Row[]): HTMLElement {
  const counts = progress(records);
  const summary = node("div", "", "views-tools");
  const caption = text("viewsProgress", counts);
  const meter = node("progress");
  meter.max = counts.total || 1;
  meter.value = counts.done;
  meter.setAttribute("aria-label", caption);
  summary.append(meter, node("span", caption));
  return summary;
}

/**
 * Show progress independently of date filters and allow inspection of contributing IDs.
 * @param editor - Current editor.
 * @param host - Full review surface.
 * @param goals - Current saved links.
 * @param records - Tasks in the active topic filter.
 */
export function review(editor: Editor, host: HTMLElement, goals: Goal[], records: Row[]): void {
  const all = rows(editor.drafts.data);
  for (const goal of goals) {
    const area = node("details", "", "views-goal");
    const ids = new Set(goal.tasks);
    const items = all.filter((row) => ids.has(row.task.id));
    const summary = node("summary");
    summary.append(node("strong", goal.title), tally(items));
    area.append(summary);
    for (const item of items) {
      const name = [item.topic.title, item.task.title, text(statuses[item.status])];
      if (item.occurrence.originalKey) name.push(calendarDay(item.occurrence.originalKey));
      const link = button(name.join(" · "), () => {
        editor.calendar.occurrence = item.occurrence.id;
        editor.calendar.card = undefined;
        editor.openRecord("action", item.task.id);
      });
      link.dataset.occurrence = item.occurrence.id;
      link.dataset.id = item.task.id;
      area.append(link);
    }
    host.append(area);
  }
  const grid = node("div", "", "views-grid");
  const heading = node("div", "", "views-review-heading");
  heading.append(node("h3", text("viewsReviewWork")), tally(records));
  host.append(heading, grid);
  for (const record of records) grid.append(card(editor, record));
  if (!records.length) grid.append(node("p", text("viewsNoTasks"), "views-hint"));
}
