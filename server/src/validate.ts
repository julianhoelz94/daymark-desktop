/** @file Bound the relay protocol and discard external diagnostics at the HTTP boundary. */
import { createHash } from "node:crypto";

/** Fixed response classifications, with no request body or provider exception attached. */
export class Denied extends Error {
  status: number;
  /** A rejected request. @param code - Public HTTP status. */
  constructor(code: number) {
    super("Request refused");
    this.status = code;
  }
}

/** Enforce one boundary. @param pass - Required condition. @param code - Public status. */
export function check(pass: unknown, code = 400): asserts pass {
  if (!pass) throw new Denied(code);
}

/** Accept only canonical UUIDs used by local records.
 * @param input - Untrusted ID.
 * @returns Lowercase UUIDv4.
 */
export function uuid(input: unknown): string {
  check(
    typeof input === "string" &&
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(input),
  );
  return input;
}

/** Validate a ciphertext address.
 * @param value - Untrusted address.
 * @returns Lowercase SHA-256 string.
 */
export function digest(value: unknown): string {
  check(typeof value === "string" && /^[\da-f]{64}$/.test(value));
  return value;
}

/** Hash an installation proof or encrypted chunk.
 * @param data - Original bytes or high entropy secret.
 * @returns SHA-256 bytes.
 */
export function hash(data: Buffer | string): Buffer {
  return createHash("sha256").update(data).digest();
}

/** Require a nonempty bounded sequence.
 * @param input - Request list.
 * @param validate - Element predicate with typed result.
 * @param limit - Maximum length.
 * @returns Normalized values.
 */
export function list(input: unknown, validate: (v: unknown) => string, limit: number): string[] {
  check(Array.isArray(input) && input.length > 0 && input.length <= limit);
  return input.map(validate);
}

/** Protocol discriminators and their only permitted supplemental fields. */
const operations: Record<string, string[]> = {
  pair: [],
  devices: [],
  approve: ["target"],
  revoke: ["target"],
  put: ["hash", "bytes"],
  get: ["hash"],
  missing: ["ids"],
  publish: ["ids", "chunks", "resources"],
  pull: [],
};
/** Enforce exact request shapes before any transaction.
 * @param input - Parsed JSON object.
 * @returns Checked envelope with fields validated when accessed.
 */
export function validate(input: unknown) {
  check(input && typeof input === "object" && !Array.isArray(input));
  const body = input as Record<string, unknown>;
  const { kind, protocol, cursor, epoch } = body;
  check(typeof kind === "string" && Object.hasOwn(operations, kind) && protocol === 1);
  const fields = [
    "kind",
    "protocol",
    "repository",
    "device",
    "history",
    "epoch",
    "cursor",
    ...operations[kind],
  ];
  check(Object.keys(body).length === fields.length && fields.every((f) => Object.hasOwn(body, f)));
  check(typeof cursor === "number" && Number.isSafeInteger(cursor) && cursor >= 0);
  return {
    body,
    kind,
    cursor,
    epoch: kind === "pair" && epoch === null ? null : uuid(epoch),
    repository: uuid(body.repository),
    device: uuid(body.device),
    history: uuid(body.history),
  };
}

/** One fully checked transport envelope. */
export type Request = ReturnType<typeof validate>;
