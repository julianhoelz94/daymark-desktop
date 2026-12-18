/** @file Project one committed set of tasks into boards, calendar days and goal totals. */
import type { TaskStatus } from "../src/entities/commands";
import type { Workspace } from "./bridge";
import { isClosed, visibleChild } from "./taskflow-state";
import { offset, type WeekItem } from "./week-days";

/** A contribution is keyed to the task, spanning all of its current occurrences. */
export interface Goal {
  id: string;
  title: string;
  tasks: string[];
}

declare module "./bridge" {
  /** Additive workflow records present in version 4 snapshots. */
  interface Workflows {
    views?: { goals: Goal[]; estimates: Record<string, number> };
  }
}

/** Reuse the occurrence and task identities of Week in every projection. */
export interface Row extends WeekItem {
  status: TaskStatus;
  closed: boolean;
  hidden: boolean;
  minutes?: number;
}

/**
 * Put dated work first with a stable tie break independent of titles or translated status.
 * @param left - First scheduled instance.
 * @param right - Second scheduled instance.
 * @returns Due-day order, then canonical occurrence key.
 */
function order(left: Row, right: Row): number {
  const a = left.occurrence.due ?? "~";
  const b = right.occurrence.due ?? "~";
  if (a === b) return left.occurrence.id.localeCompare(right.occurrence.id, "en");
  return a < b ? -1 : 1;
}

/**
 * Join the current snapshot once, including hidden children for honest counts.
 * @param data - Validated live records.
 * @param filter - A topic, all active topics using "*", or omitted for repository-wide goals.
 * @returns One row per live occurrence, including both closed states.
 */
export function rows(data: Workspace, filter?: string): Row[] {
  const topics = new Map(
    data.topics
      .filter((t) => !filter || (filter === "*" ? !t.archived : t.id === filter))
      .map((t) => [t.id, t]),
  );
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const results: Row[] = [];
  for (const occurrence of data.occurrences) {
    const task = tasks.get(occurrence.taskId);
    if (!task) continue;
    const topic = topics.get(task.topicId);
    if (!topic) continue;
    const status = occurrence.status ?? task.status;
    results.push({
      task,
      topic,
      occurrence,
      status,
      closed: isClosed(status),
      hidden: !visibleChild(data, task.id),
      minutes: data.workflows?.views?.estimates[task.id],
    });
  }
  return results.sort(order);
}

/**
 * Give each date one row for an occurrence even when the deadline shares a planned day.
 * @param records - Already filtered instances.
 * @returns Calendar date to matching work in stable order.
 */
export function dates(records: Row[]): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const record of records) {
    const days = new Set(record.occurrence.planned);
    if (record.occurrence.due) days.add(record.occurrence.due);
    for (const day of days) {
      const group = groups.get(day) ?? [];
      group.push(record);
      groups.set(day, group);
    }
  }
  return groups;
}

/**
 * Count all open instances with a role on one calendar day, separately counting prior open deadlines.
 * @param records - All statuses in the selected topic filter.
 * @param day - Chosen ISO day, independent of the wall clock.
 * @returns Workload, overdue total and matching rows including optional closed work.
 */
export function daily(records: Row[], day: string) {
  const items = records.filter((r) => r.occurrence.due === day || r.occurrence.planned.includes(day));
  const open = items.filter((r) => !r.closed);
  return {
    items,
    open: open.length,
    planned: open.filter((r) => r.occurrence.planned.includes(day)).length,
    due: open.filter((r) => r.occurrence.due === day).length,
    overdue: records.filter((r) => !r.closed && r.occurrence.due && r.occurrence.due < day).length,
    minutes: open.reduce((n, r) => n + (r.minutes ?? 0), 0),
    missing: open.filter((r) => r.minutes === undefined).length,
  };
}

/**
 * Count completed contributions without giving credit for deliberately retired work.
 * @param records - Every linked occurrence, independent of calendar assignments.
 * @returns Completed, retired and eligible counts.
 */
export function progress(records: Row[]) {
  const retired = records.filter((r) => r.status === "not_relevant").length;
  return {
    done: records.filter((r) => r.status === "completed").length,
    retired,
    total: records.length - retired,
  };
}

/**
 * Lay out a full Gregorian month without turning local midnight into a UTC timestamp.
 * @param anchor - Any supported day of the displayed month.
 * @returns Monday-aligned weeks with blank padding and adjacent navigation targets.
 */
export function monthGrid(anchor: string) {
  const first = anchor.slice(0, 7) + "-01";
  const date = new Date(first + "T12:00Z");
  const start = (date.getUTCDay() + 6) % 7;
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  const count = date.getUTCDate();
  const days = Array.from({ length: Math.ceil((start + count) / 7) * 7 }, (_, i) =>
    i >= start && i < start + count ? offset(first, i - start) : "",
  );
  return { days, previous: offset(first, -1), next: offset(first, count) };
}
