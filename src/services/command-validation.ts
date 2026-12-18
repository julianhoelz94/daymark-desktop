/** @file Decode the JSON boundary into deterministic, repository-independent v1 commands. */
import type {
  NormalizedCapture,
  NormalizedCommand,
  ErrorCode,
  MoveCommand,
  ReadCommand,
} from "../entities/commands";
import { calendarDay } from "./planning.ts";

/** Untrusted wire fields before individual type checks. */
type Fields = Record<string, unknown>;

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const envelope = ["version", "kind", "expectedRevision"];
const write = [...envelope, "mutationId"];

/**
 * Read an own field without evaluating getters when the boundary is called directly.
 * @param input - Candidate record or date array.
 * @param key - Expected property or array index.
 * @returns The stored value, still subject to validation.
 * @throws TypeError if absent, non-enumerable or computed.
 */
function dataValue(input: object, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(input, key);
  if (!property?.enumerable || !("value" in property)) throw new TypeError();
  return property.value;
}

/**
 * Accept plain data records so fields cannot be supplied by a prototype or getter.
 * @param input - Untrusted root command or nested object.
 * @returns A record whose own properties are safe to inspect.
 * @throws TypeError if the input cannot represent a JSON object.
 */
function record(input: unknown): Fields {
  if (typeof input !== "object" || input === null) throw new TypeError();
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError();
  const fields: Fields = Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string") throw new TypeError();
    fields[key] = dataValue(input, key);
  }
  return fields;
}

/**
 * Reject extra fields so retry comparisons cannot hide repository selectors or other input.
 * @param fields - Data record at one level of the request.
 * @param allowed - Exact set of permitted field names at that level.
 * @throws TypeError on a field outside the contract.
 */
function only(fields: Fields, allowed: string[]): void {
  if (Object.keys(fields).some((key) => !allowed.includes(key))) throw new TypeError();
}

/**
 * Validate identity syntax without inferring which repository owns a record.
 * @param value - Candidate identifier.
 * @returns The unchanged lowercase UUIDv4.
 */
function id(value: unknown): string {
  if (typeof value !== "string" || !uuidV4.test(value)) throw new TypeError();
  return value;
}

/**
 * Preserve line breaks while removing incidental whitespace around text.
 * @param value - Supplied title, point or reply.
 * @returns Nonempty trimmed text.
 */
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new TypeError();
  return value.trim();
}

/**
 * Reject coercion and prevent two different revision numbers rounding to the same value.
 * @param value - Expected version of the repository.
 * @returns A nonnegative safe integer.
 */
function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new TypeError();
  return value;
}

/**
 * Require a four-digit year in the contract's calendar range.
 * @param value - Wire date without a time or offset.
 * @returns A validated ISO day.
 * @throws TypeError for an incorrect field type and RangeError for a malformed calendar day.
 */
function day(value: unknown): string {
  if (typeof value !== "string") throw new TypeError();
  if (value.startsWith("0000")) throw new RangeError();
  return calendarDay(value);
}

/**
 * Read a meeting point with optional reply and agenda reference.
 * @param input - Supplied point object.
 * @returns Point fields in canonical order, omitting absent properties.
 */
function point(input: unknown): NonNullable<NormalizedCapture["point"]> {
  const fields = record(input);
  only(fields, ["text", "reply", "agendaTaskId"]);
  const result: NonNullable<NormalizedCapture["point"]> = { text: text(fields.text) };
  if (Object.hasOwn(fields, "reply")) result.reply = text(fields.reply);
  if (Object.hasOwn(fields, "agendaTaskId")) result.agendaTaskId = id(fields.agendaTaskId);
  return result;
}

/**
 * Normalize planned days as an ordered set without mutating the caller's array.
 * @param input - Supplied action with independent optional dates.
 * @returns A fresh action with explicit empty dates when unspecified.
 */
function action(input: unknown): NonNullable<NormalizedCapture["action"]> {
  const fields = record(input);
  only(fields, ["title", "planned", "due"]);
  const days = Object.hasOwn(fields, "planned") ? fields.planned : [];
  // A dense JSON array has one own key for each element, plus its length.
  if (!Array.isArray(days) || Reflect.ownKeys(days).length !== days.length + 1) throw new TypeError();
  const planned = new Set<string>();
  for (let i = 0; i < days.length; i++) planned.add(day(dataValue(days, String(i))));
  const due = Object.hasOwn(fields, "due") ? fields.due : null;
  return {
    title: text(fields.title),
    planned: [...planned].sort(),
    due: due === null ? null : day(due),
  };
}

/**
 * Decode the current snapshot request or an explicit revision check.
 * @param fields - Read command after envelope validation.
 * @returns The canonical read request.
 */
function read(fields: Fields): ReadCommand {
  only(fields, envelope);
  const result: ReadCommand = { version: 1, kind: "read" };
  if (Object.hasOwn(fields, "expectedRevision"))
    result.expectedRevision = revision(fields.expectedRevision);
  return result;
}

/**
 * Decode an entire capture before any meeting or task can be created.
 * @param fields - Capture command after envelope validation.
 * @returns The normalized capture request.
 */
function capture(fields: Fields): NormalizedCapture {
  only(fields, [...write, "topicId", "meeting", "point", "action"]);
  const result: NormalizedCapture = {
    version: 1,
    kind: "capture",
    mutationId: id(fields.mutationId),
    expectedRevision: revision(fields.expectedRevision),
    topicId: id(fields.topicId),
    meeting: text(fields.meeting),
  };
  if (Object.hasOwn(fields, "point")) result.point = point(fields.point);
  if (Object.hasOwn(fields, "action")) result.action = action(fields.action);
  return result;
}

/**
 * Identify one exact occurrence and both calendar days for the move.
 * @param fields - Move command after envelope validation.
 * @returns The normalized move request.
 */
function move(fields: Fields): MoveCommand {
  only(fields, [...write, "taskId", "occurrenceId", "from", "to"]);
  return {
    version: 1,
    kind: "move",
    mutationId: id(fields.mutationId),
    expectedRevision: revision(fields.expectedRevision),
    taskId: id(fields.taskId),
    occurrenceId: id(fields.occurrenceId),
    from: day(fields.from),
    to: day(fields.to),
  };
}

/**
 * Validate an untrusted request before repository access. Rebuilding every object in a fixed order
 * makes equivalent payloads serialize identically when a window retries a mutation.
 * @param input - Unknown value supplied by the calling window.
 * @returns A detached command or a stable error code without any draft content.
 */
export function parseCommand(input: unknown): NormalizedCommand | ErrorCode {
  try {
    const fields = record(input);
    if (!Number.isSafeInteger(fields.version)) return "invalid_request";
    if (fields.version !== 1) return "unsupported_version";
    if (typeof fields.kind !== "string") return "invalid_request";
    switch (fields.kind) {
      case "read":
        return read(fields);
      case "capture":
        return capture(fields);
      case "move":
        return move(fields);
      default:
        return "unknown_command";
    }
  } catch (error) {
    return error instanceof RangeError ? "invalid_date" : "invalid_request";
  }
}
