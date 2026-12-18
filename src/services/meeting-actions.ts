/** @file Prepare one atomic, repository-local change without altering a committed snapshot. */
import type {
  NormalizedCapture,
  ErrorCode,
  MoveCommand,
  Mutation,
  Snapshot,
} from "../entities/commands";

/**
 * Add the optional point, keeping a reference to existing work separate from a new action.
 * @param next - Private copy belonging to this capture.
 * @param meetingId - Identity of the newly created meeting.
 * @param point - Validated input whose agenda target has already been checked.
 * @returns The exact source IDs to attach to a new task.
 */
function addPoint(next: Snapshot, meetingId: string, point: NormalizedCapture["point"]) {
  if (!point) return { pointId: null, replyId: null };
  const pointId = crypto.randomUUID();
  next.points.push({ id: pointId, meetingId, text: point.text });
  if (point.agendaTaskId) {
    next.links.push({ kind: "agenda", meetingId, taskId: point.agendaTaskId, pointId, replyId: null });
  }
  if (!point.reply) return { pointId, replyId: null };
  const replyId = crypto.randomUUID();
  next.replies.push({ id: replyId, pointId, text: point.reply });
  return { pointId, replyId };
}

/**
 * Check every external ID before constructing any part of the meeting.
 * @param current - Last committed state in the calling window's repository.
 * @param command - Validated capture request.
 * @returns A complete candidate revision or a non-disclosing scope error.
 */
function capture(current: Snapshot, command: NormalizedCapture): Snapshot | ErrorCode {
  const { topicId, meeting, point, action } = command;
  if (!current.topicIds.includes(topicId)) return "out_of_scope";
  const target = point?.agendaTaskId;
  if (target && !current.tasks.some((task) => task.id === target)) return "out_of_scope";

  const next = structuredClone(current);
  const meetingId = crypto.randomUUID();
  next.revision++;
  next.meetings.push({ id: meetingId, topicId, title: meeting });
  const source = addPoint(next, meetingId, point);
  if (action) {
    const taskId = crypto.randomUUID();
    next.tasks.push({ id: taskId, topicId, title: action.title, status: "todo" });
    next.occurrences.push({
      id: crypto.randomUUID(),
      taskId,
      planned: [...action.planned],
      due: action.due,
    });
    next.links.push({ kind: "action", meetingId, taskId, ...source });
  }
  return next;
}

/**
 * Move an assignment within its occurrence, preserving the due day and every other occurrence.
 * @param current - Immutable input snapshot.
 * @param command - Validated task, occurrence and day pair.
 * @returns A candidate state, the original revision for a no-op, or a rejection code.
 */
function move(current: Snapshot, command: MoveCommand): Snapshot | ErrorCode {
  const { taskId, occurrenceId, from, to } = command;
  const index = current.occurrences.findIndex((row) => row.taskId === taskId && row.id === occurrenceId);
  if (index < 0) return "out_of_scope";
  const days = new Set(current.occurrences[index].planned);
  if (!days.delete(from)) return "missing_plan";
  if (from === to) return current;
  days.add(to);
  const next = structuredClone(current);
  next.occurrences[index].planned = [...days].sort();
  next.revision++;
  return next;
}

/**
 * Prepare one change after the repository has checked for a replay and verified the revision.
 * @param current - Current repository data.
 * @param command - Validated write operation.
 * @returns The complete next state or the reason the write was rejected.
 */
export function applyMutation(current: Snapshot, command: Mutation): Snapshot | ErrorCode {
  return command.kind === "capture" ? capture(current, command) : move(current, command);
}
