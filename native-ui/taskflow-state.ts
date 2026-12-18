/** @file Project visible descendants without altering repository or progress counts. */
import type { Workspace } from "./bridge";

/** Fixed anchor and missed-day policy shared by all instances of a task. */
export interface Rule {
  frequency: string;
  interval: number;
  start: string;
  stop: string | null;
  weekdays: number[];
  missed: "one" | "all";
}

/** Current generation cursor, independent of manual plans. */
export interface Series {
  taskId: string;
  rule: Rule;
  through: string;
  ended: boolean;
}

/** One direct edge plus the parent's own child visibility. */
interface Edge {
  taskId: string;
  parentId: string | null;
  followsId: string | null;
  hidden: boolean;
}

declare module "./bridge" {
  /** Only version-four snapshots carry task relationships and series. */
  interface Workflows {
    taskflow?: { edges: Edge[]; series: Series[] };
  }
}

/**
 * Both terminal states leave open work queues.
 * @param status - Stored task or occurrence status.
 * @returns True for completed or deliberately retired work.
 */
export function isClosed(status: string): boolean {
  return status === "completed" || status === "not_relevant";
}

/**
 * Hide nested children only behind an open, explicitly collapsed ancestor.
 * @param data - Immutable repository snapshot.
 * @param taskId - Stable identity of the candidate.
 * @returns Whether this task can appear in the projection.
 */
export function visibleChild(data: Workspace, taskId: string): boolean {
  const edges = data.workflows?.taskflow?.edges;
  if (!edges?.length) return true;
  const seen = new Set<string>();
  let parent = edges.find((edge) => edge.taskId === taskId)?.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const edge = edges.find((item) => item.taskId === parent);
    if (edge?.hidden && !isClosed(data.tasks.find((task) => task.id === parent)?.status ?? "completed"))
      return false;
    parent = edge?.parentId;
  }
  return true;
}

/** One saved task. */
export type Task = Workspace["tasks"][number];

/**
 * Traverse through closed children to find every affected descendant, independent of visibility.
 * @param data - Immutable repository snapshot.
 * @param parent - Root task.
 * @param deleting - Include previously closed work for a deletion review.
 * @returns Stable ID order for comparison with the transaction's fresh lookup.
 */
export function descendants(data: Workspace, parent: string, deleting: boolean): Task[] {
  const edges = data.workflows?.taskflow?.edges;
  if (!edges?.length) return [];
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge.parentId) continue;
    const ids = children.get(edge.parentId) ?? [];
    children.set(edge.parentId, ids);
    ids.push(edge.taskId);
  }
  const seen = new Set([parent]);
  for (const key of seen) for (const child of children.get(key) ?? []) seen.add(child);
  seen.delete(parent);
  return data.tasks
    .filter((task) => seen.has(task.id) && (deleting || !isClosed(task.status)))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Find a cadence by stable task identity.
 * @param data - Immutable repository snapshot.
 * @param task - Task or series ID.
 * @returns Cadence, including ended series with history.
 */
export function series(data: Workspace, task: string): Series | undefined {
  return data.workflows?.taskflow?.series.find((s) => s.taskId === task);
}
