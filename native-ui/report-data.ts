/** @file Stable, linked reporting rows. Filters never alter the source snapshot. */
import type { Workspace } from "./bridge";
import { mentionText } from "./mention-data";
import { isClosed } from "./taskflow-state";

/** Device-local report choices. The cutoff is saved so an overdue view is reproducible. */
export interface Filter {
  name: string;
  kind: string;
  topic: string;
  start: string;
  end: string;
  until: string;
  group: string;
  sort: string;
  columns: string;
  density: string;
  theme: string;
}
/** Native data omits device identity and never reinterprets a manual reporting date. */
export interface Summary {
  completed: Record<string, string>;
  focus: { id: string; day: string; seconds: number }[];
}
/** One live target, potentially shared by multiple references. */
export interface Entry {
  key: string;
  title: string;
  topic: string;
  day: string;
  view: "action" | "meeting";
  id: string;
  focus?: string;
}

/** Inclusive ISO dates in the stored calendar.
 * @param f - Report definition.
 * @param day - YYYY-MM-DD or an undated record.
 * @returns Whether this label belongs to the interval.
 */
function within(f: Filter, day: string): boolean {
  if (!day) return !f.start && !f.end;
  return (!f.start || day >= f.start) && (!f.end || day <= f.end);
}

/** Identify explicit and linked follow-ups. @param data - Live records. @returns Distinct task identities. */
function followUps(data: Workspace) {
  const follow = new Set(data.links.filter((l) => l.kind === "action").map((l) => l.taskId));
  for (const edge of data.workflows!.taskflow!.edges) if (edge.followsId) follow.add(edge.taskId);
  return follow;
}
/** Compute the reference sets once, regardless of how many links point to each task.
 * @param data - Local saved snapshot.
 * @param f - Selected report.
 * @param summary - Completion dates by occurrence.
 * @returns One entry per qualifying task.
 */
function work(data: Workspace, f: Filter, summary: Summary): Entry[] {
  const follow = followUps(data);
  const selected = new Map<string, string>();
  for (const o of data.occurrences) {
    const closed = isClosed(o.status!);
    const day = f.kind === "completed" ? (summary.completed[o.id] ?? "") : (o.due ?? "");
    const matches =
      f.kind === "completed"
        ? o.status === "completed"
        : !closed && (f.kind === "follow" ? follow.has(o.taskId) : !!day && day < f.until);
    if (matches && within(f, day) && day < (selected.get(o.taskId) ?? "~")) selected.set(o.taskId, day);
  }
  return data.tasks
    .filter((t) => selected.has(t.id))
    .map((t) => ({
      key: t.id,
      title: mentionText(data, t.title),
      topic: t.topicId,
      day: selected.get(t.id)!,
      view: "action",
      id: t.id,
    }));
}

/** Preserve the point identity separately from its owning meeting.
 * @param data - Saved workspace.
 * @param f - Inclusive date range.
 * @returns One entry for each outstanding question.
 */
function pending(data: Workspace, f: Filter): Entry[] {
  const meetings = new Map(data.meetings.map((m) => [m.id, m]));
  const result: Entry[] = [];
  for (const point of data.points) {
    const m = meetings.get(point.meetingId)!;
    if (point.awaitingReply && within(f, m.day ?? ""))
      result.push({
        key: point.id,
        id: m.id,
        view: "meeting",
        title: mentionText(data, point.text),
        focus: "point-" + point.id,
        topic: m.topicId,
        day: m.day ?? "",
      });
  }
  return result;
}

/** Order deterministically within each group. Return raw durations in separate units.
 * @param data - Committed records.
 * @param f - View definition.
 * @param summary - Revision-checked measurements.
 * @returns Filtered rows, reported days and independent timer total.
 */
export function project(data: Workspace, f: Filter, summary: Summary) {
  const entries = f.kind === "pending" ? pending(data, f) : work(data, f, summary);
  const filtered = entries.filter((e) => !f.topic || e.topic === f.topic);
  const topics = new Map(data.topics.map((t) => [t.id, t.title]));
  /** Read the group heading. @param r - Current row. @returns Heading or empty string. */
  const group = (r: Entry) =>
    f.group === "topic" ? topics.get(r.topic)! : f.group === "date" ? r.day || "Undated" : "";
  /** Choose a stable sort key. @param r - Current row. @returns Text for comparison. */
  const field = (r: Entry) => (f.sort === "title" ? r.title : r.day || "~");
  filtered.sort(
    (a, b) =>
      group(a).localeCompare(group(b)) || field(a).localeCompare(field(b)) || a.key.localeCompare(b.key),
  );
  const days = Object.entries(data.workflows!.timebook!.hours)
    .filter(([day]) => within(f, day))
    .sort();
  const seconds = summary.focus.filter((s) => within(f, s.day)).reduce((sum, s) => sum + s.seconds, 0);
  return { filtered, group, topics, days, seconds, minutes: days.reduce((sum, [, n]) => sum + n, 0) };
}
