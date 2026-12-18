/** @file Project calendar days and occurrence identities without converting them to local instants. */
import type { Occurrence } from "../src/entities/commands";
import type { Workspace } from "./bridge";
import { isClosed, visibleChild } from "./taskflow-state";

/** Display topic and task labels separately from the independently scheduled occurrence. */
export interface WeekItem {
  occurrence: Occurrence;
  task: Workspace["tasks"][number];
  topic: Workspace["topics"][number];
}

/** A date can carry both roles for this occurrence. */
export interface Card extends WeekItem {
  day: string;
  planned: boolean;
  due: boolean;
}

/** One Monday-first column. */
interface Column {
  iso: string;
  cards: Card[];
}

/** Counts refer to visible cards. Hidden weekend work never enters the unassigned list. */
interface Board {
  days: Column[];
  unscheduled: WeekItem[];
  cards: number;
  planned: number;
  deadlines: number;
  hidden: number;
}

/** Read the system's calendar date once, independently of any stored dates. @returns Local today in ISO form. */
export function today(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}

/**
 * Use the UTC calendar only as a Gregorian day counter.
 * @param day - Validated YYYY-MM-DD.
 * @param distance - Signed count of days.
 * @returns ISO day or an empty string beyond the supported calendar.
 */
export function offset(day: string, distance: number): string {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + distance);
  return date.getUTCFullYear() > 0 && date.getUTCFullYear() <= 9999
    ? date.toISOString().slice(0, 10)
    : "";
}

/**
 * Select days independently from the workday filter.
 * @param anchor - Any day of the desired week.
 * @returns Up to seven valid days starting on Monday.
 */
function columns(anchor: string): Column[] {
  const first = 1 - (new Date(anchor + "T12:00:00Z").getUTCDay() || 7);
  return Array.from({ length: 7 }, (_, i) => ({ iso: offset(anchor, first + i), cards: [] })).filter(
    (day) => day.iso,
  );
}

/**
 * Count a day with both roles just once, without merging distinct instances of a series.
 * @param board - Visible columns and aggregate counters.
 * @param item - One scheduled or unscheduled instance.
 * @param weekend - ISO days omitted by the workday preference.
 * @param closed - Exclude terminal work from workload counts.
 */
function assign(board: Board, item: WeekItem, weekend: Set<string>, closed: boolean): void {
  const { planned, due } = item.occurrence;
  if (!closed && !planned.length && !due) board.unscheduled.push(item);
  const dates = new Set(planned);
  if (!closed) board.hidden += Array.from(weekend).filter((day) => dates.has(day) || due === day).length;
  for (const column of board.days) {
    const day = column.iso;
    const plan = dates.has(day);
    if (!plan && day !== due) continue;
    column.cards.push({ ...item, day, planned: plan, due: day === due });
    if (closed) continue;
    board.cards++;
    if (plan) board.planned++;
    if (day === due) board.deadlines++;
  }
}

/**
 * Project a single topic or all active topics from immutable repository data.
 * @param data - Validated committed snapshot.
 * @param filter - Stable topic ID or "*" for the combined view.
 * @param anchor - ISO day within the selected week.
 * @param workdays - Hide weekend columns without changing the model.
 * @param showClosed - Keep closed cards for inspection and reopening.
 * @param showHidden - Temporarily reveal collapsed subtasks in this tab.
 * @returns Visible cards and distinct open role counts.
 */
export function project(
  data: Workspace,
  filter: string,
  anchor: string,
  workdays: boolean,
  showClosed = true,
  showHidden = false,
): Board {
  const topics = new Map(
    data.topics.filter((t) => (filter === "*" ? !t.archived : t.id === filter)).map((t) => [t.id, t]),
  );
  const tasks = new Map(data.tasks.map((task) => [task.id, task]));
  const days = columns(anchor);
  const weekend = new Set(workdays ? days.splice(5).map((day) => day.iso) : []);
  const board: Board = { days, cards: 0, planned: 0, deadlines: 0, hidden: 0, unscheduled: [] };
  for (const occurrence of data.occurrences) {
    const task = tasks.get(occurrence.taskId);
    if (!task) continue;
    const topic = topics.get(task.topicId);
    const closed = !!data.workflows?.taskflow && isClosed(occurrence.status ?? task.status);
    if (topic && (!closed || showClosed) && (showHidden || visibleChild(data, task.id)))
      assign(board, { task, topic, occurrence }, weekend, closed);
  }
  return board;
}
