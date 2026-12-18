/** @file Version 1 of the JSON command contract for a repository-bound window. */

/** Read the latest state, optionally requiring a particular repository revision. */
export interface ReadCommand {
  version: 1;
  kind: "read";
  expectedRevision?: number;
}

/** All writes identify the user's intent separately from the records they affect. */
interface WriteRequest {
  version: 1;
  mutationId: string;
  expectedRevision: number;
}

/** Capture a meeting, optionally with a point, reply, agenda reference and new action. */
export interface CaptureCommand extends WriteRequest {
  kind: "capture";
  topicId: string;
  meeting: string;
  point?: { text: string; reply?: string; agendaTaskId?: string };
  action?: { title: string; planned?: string[]; due?: string | null };
}

/** Move only the specified date assignment of one occurrence. */
export interface MoveCommand extends WriteRequest {
  kind: "move";
  taskId: string;
  occurrenceId: string;
  from: string;
  to: string;
}

/** Commands never select their own repository. */
export type Command = ReadCommand | CaptureCommand | MoveCommand;

/** Once decoded, an action always has a list of days and a nullable deadline. */
export interface NormalizedCapture extends CaptureCommand {
  action?: Required<NonNullable<CaptureCommand["action"]>>;
}

/** Only normalized writes can be compared with repository-local receipts. */
export type Mutation = NormalizedCapture | MoveCommand;

/** Internal repository input after validation and application of defaults. */
export type NormalizedCommand = ReadCommand | Mutation;

/** Language-independent status values. */
export type TaskStatus = "todo" | "in_progress" | "waiting" | "completed" | "not_relevant";

/** One occurrence may be planned for multiple days without moving its deadline. */
export interface Occurrence {
  id: string;
  taskId: string;
  status?: TaskStatus;
  originalKey?: string | null;
  planned: string[];
  due: string | null;
}

/** An agenda reference points at existing work. An action records the origin of new work. */
export interface MeetingLink {
  kind: "agenda" | "action";
  meetingId: string;
  taskId: string;
  pointId: string | null;
  replyId: string | null;
}

/** Stable IDs preserve relationships across duplicate titles and calendar moves. */
export interface Snapshot {
  repositoryId: string;
  revision: number;
  topicIds: string[];
  meetings: {
    id: string;
    topicId: string;
    title: string;
    day?: string | null;
    note?: string;
    decision?: string;
  }[];
  points: { id: string; meetingId: string; text: string; awaitingReply?: boolean }[];
  replies: { id: string; pointId: string; text: string }[];
  tasks: {
    id: string;
    topicId: string;
    title: string;
    status: TaskStatus;
    priority?: number;
    focus?: boolean;
  }[];
  occurrences: Occurrence[];
  links: MeetingLink[];
}

/** Codes are stable across languages. Failure results never contain the rejected draft. */
export type ErrorCode =
  | "unsupported_version"
  | "unknown_command"
  | "invalid_request"
  | "invalid_date"
  | "out_of_scope"
  | "stale_revision"
  | "mutation_conflict"
  | "missing_plan";

/** A successful mutation returns its original snapshot, even on a later retry. */
export type CommandResult =
  | { version: 1; ok: true; snapshot: Snapshot }
  | { version: 1; ok: false; error: { code: ErrorCode }; revision: number; retainDraft: true };
