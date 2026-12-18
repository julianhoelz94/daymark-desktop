/** @file Offline handoff acceptance scenario for two future native test drivers. */
import { createHash } from "node:crypto";
import { expect } from "vitest";
import { fixtureFactory } from "./fixtures";

/** Project just the seeded records, including the original unsent change, from each host. */
export interface PortableRecords {
  repositoryId: string;
  historyId: string;
  topic: { id: string; title: string };
  meeting: { id: string; topicId: string; title: string };
  point: { id: string; meetingId: string; text: string };
  reply: { id: string; pointId: string; text: string };
  task: { id: string; topicId: string; title: string };
  action: {
    id: string;
    kind: "action";
    taskId: string;
    meetingId: string;
    pointId: string;
    replyId: string;
  };
  occurrence: { id: string; taskId: string; planned: string[]; due: string };
  resource: { id: string; topicId: string; taskId: string; bytes: number[]; hash: string };
  unsent: { id: string; replyId: string; text: string };
}

/** After refusal the driver reads back the untouched file without exposing a session. */
export type OpenResult =
  | { state: "update-required"; file: Uint8Array }
  | {
      state: "ready";
      read: () => Promise<PortableRecords>;
      move: (occurrenceId: string, from: string, to: string) => Promise<void>;
      close: () => Promise<Uint8Array>;
    };

/** Each isolated driver logs attempted effects including "deliver", even when blocked. */
export interface OfflineHost {
  createAndClose: (records: PortableRecords) => Promise<Uint8Array>;
  openOffline: (closedFile: Uint8Array) => Promise<OpenResult>;
  effects: string[];
}

/**
 * Advance a synthetic ISO day without changing dates across system time zones.
 * @param day - A valid generated calendar date.
 * @param count - Number of days after the original assignment.
 * @returns The destination in ISO calendar form.
 */
function daysAfter(day: string, count: number): string {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/**
 * Generate a synthetic meeting, a linked action and original attachment content.
 * @param seed - Replayable source of invented text and dates. IDs are always fresh.
 * @returns The expected logical records independently of the storage format.
 */
function records(seed: number): PortableRecords {
  const next = fixtureFactory(seed);
  const sample = next();
  const other = next();
  const topicId = crypto.randomUUID();
  const meetingId = crypto.randomUUID();
  const pointId = crypto.randomUUID();
  const replyId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const bytes = new TextEncoder().encode(other.reply);
  return {
    repositoryId: crypto.randomUUID(),
    historyId: crypto.randomUUID(),
    topic: { id: topicId, title: other.meeting },
    meeting: { id: meetingId, topicId, title: sample.meeting },
    point: { id: pointId, meetingId, text: other.task },
    reply: { id: replyId, pointId, text: sample.reply },
    task: { id: taskId, topicId, title: sample.task },
    action: { id: crypto.randomUUID(), kind: "action", taskId, meetingId, pointId, replyId },
    occurrence: {
      id: crypto.randomUUID(),
      taskId,
      planned: [sample.planned, daysAfter(sample.planned, 3)],
      due: sample.due,
    },
    resource: { id: crypto.randomUUID(), topicId, taskId, bytes: [...bytes], hash: sha256(bytes) },
    unsent: { id: crypto.randomUUID(), replyId, text: sample.reply },
  };
}

/**
 * Hash the actual bytes of a resource or an entire refused file.
 * @param bytes - Bytes read back from the receiving host.
 * @returns Lowercase SHA-256 digest.
 */
function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Compare logical content across storage engines and ignore object key order.
 * @param rows - Seeded records including actual embedded bytes.
 * @returns SHA-256 of the sorted projection with the declared hash in place of attachment bytes.
 */
function digest(rows: PortableRecords): string {
  const canonical = JSON.stringify(rows, (key, value) => {
    if (key === "bytes") return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
  return sha256(canonical);
}

/**
 * Verify a deliberate move of a closed repository and close it before the next handoff.
 * @param host - Receiving driver in an offline profile.
 * @param file - Self-contained bytes from the previous close.
 * @param expected - Exact identities and content expected at this step.
 * @param stage - Diagnostic for a failed transfer.
 * @param to - Optional new planned day for the edit on the second host.
 * @returns Bytes of the self-contained file after closing the host.
 */
async function reopen(
  host: OfflineHost,
  file: Uint8Array,
  expected: PortableRecords,
  stage: string,
  to?: string,
) {
  const session = await host.openOffline(file);
  if (session.state !== "ready") throw Error(stage + " refused a compatible file");
  let closed: Uint8Array;
  try {
    const actual = await session.read();
    expect(sha256(Uint8Array.from(actual.resource.bytes)), stage + " attachment hash").toBe(
      actual.resource.hash,
    );
    expect(digest(actual), stage + " digest").toBe(digest(expected));
    expect(actual, stage).toStrictEqual(expected);
    if (to) await session.move(expected.occurrence.id, expected.occurrence.planned[0], to);
  } finally {
    closed = await session.close();
  }
  return closed;
}

/**
 * Move one closed repository between offline hosts. Only the first planned day may change.
 * @param windows - Original driver and final recipient.
 * @param mac - Clean second driver.
 * @param seed - Printed by the caller to reproduce fixture content.
 */
export async function verifyHandoff(windows: OfflineHost, mac: OfflineHost, seed: number) {
  const expected = records(seed);
  const outbound = await windows.createAndClose(structuredClone(expected));
  const to = daysAfter(expected.occurrence.planned[0], 1);
  const returned = await reopen(mac, outbound, expected, "macOS open", to);
  expected.occurrence.planned[0] = to;
  await reopen(windows, returned, expected, "Windows reopen");
  expect([...windows.effects, ...mac.effects], "offline delivery").not.toContain("deliver");
}

/**
 * Attempt to open a newer file on a host without a compatible reader.
 * @param writer - Driver requiring a newer reader.
 * @param older - Driver instrumented to record every attempted side effect.
 * @param seed - Printed by the caller for replay.
 */
export async function verifyRefusal(writer: OfflineHost, older: OfflineHost, seed: number) {
  const file = await writer.createAndClose(records(seed));
  const before = sha256(file);
  const result = await older.openOffline(file);
  if (result.state === "ready") {
    await result.close();
    throw Error("Incompatible reader opened the repository");
  }
  expect(result.state).toBe("update-required");
  expect(sha256(result.file), "refusal bytes").toBe(before);
  expect(older.effects, "refusal effects").toEqual([]);
}
