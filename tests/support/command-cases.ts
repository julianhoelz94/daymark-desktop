/** @file Reusable v1 acceptance cases for a reference or future native adapter. */
import { beforeEach, describe, expect, it } from "vitest";
import type {
  CaptureCommand,
  CommandResult,
  ErrorCode,
  MoveCommand,
  Snapshot,
} from "../../src/entities/commands";
import { fixtureFactory, newSeed } from "./fixtures";

/** Untrusted input also exercises rejection before any write. */
type Send = (input: unknown) => CommandResult | Promise<CommandResult>;

/** Two independently bound windows sharing the same freshly initialized repository. */
type Windows = { send: Send; peer: Send };

/**
 * Extract a successful snapshot so subsequent assertions can follow generated IDs.
 * @param result - Actual response from the adapter.
 * @returns Committed state, with generated identities intact.
 */
function saved(result: CommandResult): Snapshot {
  if (!result.ok) throw Error("Unexpected command failure: " + result.error.code);
  expect(result.version).toBe(1);
  return result.snapshot;
}

/**
 * Assert a structured error, an untouched caller draft and no repository changes.
 * @param send - Window under test.
 * @param request - Command to reject.
 * @param code - Expected language-independent error code.
 * @param before - Exact state expected after the rejection.
 * @returns A promise that resolves after the verification read.
 */
async function rejected(send: Send, request: unknown, code: ErrorCode, before: Snapshot): Promise<void> {
  const draft = structuredClone(request);
  expect(await send(request)).toStrictEqual({
    version: 1,
    ok: false,
    error: { code },
    revision: before.revision,
    retainDraft: true,
  });
  expect(request).toStrictEqual(draft);
  expect(saved(await send({ version: 1, kind: "read" }))).toStrictEqual(before);
}

/**
 * Register the same black-box checks for each command implementation.
 * @param name - Adapter name in the test report.
 * @param open - Bind two windows to an isolated copy of the supplied records per test.
 */
export function commandCases(
  name: string,
  open: (initial: Snapshot) => Windows | Promise<Windows>,
): void {
  const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
  const sample = fixtureFactory(seed)();
  const topicId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const occurrenceId = crypto.randomUUID();
  const initial: Snapshot = {
    repositoryId: crypto.randomUUID(),
    revision: 0,
    topicIds: [topicId],
    meetings: [],
    points: [],
    replies: [],
    links: [],
    tasks: [
      { id: taskId, topicId, title: sample.task, status: "in_progress" },
      { id: crypto.randomUUID(), topicId, title: sample.task, status: "todo" },
    ],
    occurrences: [
      { id: occurrenceId, taskId, planned: ["2032-01-02", "2032-01-06"], due: "2032-01-07" },
      { id: crypto.randomUUID(), taskId, planned: ["2032-01-05"], due: null },
    ],
  };
  const capture: CaptureCommand = {
    version: 1,
    kind: "capture",
    mutationId: crypto.randomUUID(),
    expectedRevision: 0,
    topicId,
    meeting: sample.meeting,
  };
  const move: MoveCommand = {
    version: 1,
    kind: "move",
    mutationId: crypto.randomUUID(),
    expectedRevision: 0,
    taskId,
    occurrenceId,
    from: "2032-01-02",
    to: "2032-01-05",
  };
  const read = { version: 1, kind: "read" };
  const action = { title: sample.task };
  const point = { text: sample.meeting, reply: sample.reply };
  const failures: [string, unknown, ErrorCode][] = [
    ["future version", { ...read, version: 2 }, "unsupported_version"],
    ["unknown command", { ...read, kind: "erase" }, "unknown_command"],
    ["repository override", { ...read, repositoryId: crypto.randomUUID() }, "invalid_request"],
    ["stale read", { ...read, expectedRevision: 1 }, "stale_revision"],
    ["stale capture", { ...capture, expectedRevision: 1 }, "stale_revision"],
    ["foreign topic", { ...capture, topicId: crypto.randomUUID() }, "out_of_scope"],
    ["foreign task", { ...move, taskId: crypto.randomUUID() }, "out_of_scope"],
    ["foreign occurrence", { ...move, occurrenceId: crypto.randomUUID() }, "out_of_scope"],
    ["wrong task for occurrence", { ...move, taskId: initial.tasks[1].id }, "out_of_scope"],
    ["unassigned source day", { ...move, from: "2032-01-01" }, "missing_plan"],
    ["invalid move", { ...move, to: "2031-02-29" }, "invalid_date"],
    [
      "invalid deadline",
      { ...capture, point, action: { ...action, due: "2032-02-30" } },
      "invalid_date",
    ],
    [
      "one invalid plan",
      { ...capture, point, action: { ...action, planned: [sample.planned, "2032-04-31"] } },
      "invalid_date",
    ],
    [
      "foreign agenda reference",
      { ...capture, point: { ...point, agendaTaskId: crypto.randomUUID() }, action },
      "out_of_scope",
    ],
  ];

  describe(name + " · DAYMARK_SEED=" + seed, () => {
    let send: Send;
    let peer: Send;
    beforeEach(async () => {
      ({ send, peer } = await open(structuredClone(initial)));
    });

    it.each(failures)("rejects %s without partial writes", async (_, request, code) => {
      await rejected(send, request, code, initial);
    });

    it("allows a meeting alone and an unanswered point under an identical meeting title", async () => {
      const first = saved(await send(capture));
      const meeting = { id: expect.any(String), topicId, title: sample.meeting };
      expect(first).toStrictEqual({ ...initial, revision: 1, meetings: [meeting] });
      const second = saved(
        await peer({
          ...capture,
          expectedRevision: 1,
          mutationId: crypto.randomUUID(),
          point: { text: point.text },
        }),
      );
      const secondId = second.meetings[1].id;
      expect(secondId).not.toBe(first.meetings[0].id);
      expect(second).toStrictEqual({
        ...first,
        revision: 2,
        meetings: [...first.meetings, meeting],
        points: [{ id: expect.any(String), meetingId: secondId, text: point.text }],
      });
    });

    it("creates an unscheduled action without a point, reply or deadline", async () => {
      const row = saved(await send({ ...capture, action }));
      const created = row.tasks.at(-1)!;
      expect(row).toStrictEqual({
        ...initial,
        revision: 1,
        meetings: [{ id: expect.any(String), topicId, title: sample.meeting }],
        tasks: [
          ...initial.tasks,
          { id: expect.any(String), topicId, title: sample.task, status: "todo" },
        ],
        occurrences: [
          ...initial.occurrences,
          { id: expect.any(String), taskId: created.id, planned: [], due: null },
        ],
        links: [
          {
            kind: "action",
            meetingId: row.meetings[0].id,
            pointId: null,
            replyId: null,
            taskId: created.id,
          },
        ],
      });
    });

    it("links agenda and action by ID despite duplicate titles and preserves leap day", async () => {
      const request = {
        ...capture,
        point: { ...point, agendaTaskId: taskId },
        action: { ...action, planned: ["2032-03-01", "2032-02-29", "2032-02-29"], due: sample.due },
      };
      const row = saved(await send(request));
      const meetingId = row.meetings[0].id;
      const pointId = row.points[0].id;
      const replyId = row.replies[0].id;
      const created = row.tasks.at(-1)!;
      expect(new Set(row.tasks.map((task) => task.id)).size).toBe(3);
      expect(row.points).toEqual([{ id: pointId, meetingId, text: point.text }]);
      expect(row.replies).toEqual([{ id: replyId, pointId, text: point.reply }]);
      expect(row.links).toHaveLength(2);
      expect(row.links).toContainEqual({ kind: "agenda", meetingId, pointId, replyId: null, taskId });
      expect(row.links).toContainEqual({
        kind: "action",
        meetingId,
        pointId,
        replyId,
        taskId: created.id,
      });
      expect(row.occurrences.at(-1)).toEqual({
        id: expect.any(String),
        taskId: created.id,
        planned: ["2032-02-29", "2032-03-01"],
        due: sample.due,
      });
      const retry = {
        ...request,
        action: { due: sample.due, planned: ["2032-02-29", "2032-03-01"], ...action },
      };
      expect(saved(await peer(retry))).toStrictEqual(row);
    });

    it.each([
      ["keeps distinct occurrences on one day", "2032-01-05", ["2032-01-05", "2032-01-06"], 1],
      ["merges the same occurrence on one day", "2032-01-06", ["2032-01-06"], 1],
      ["leaves the same-day move unchanged", "2032-01-02", ["2032-01-02", "2032-01-06"], 0],
    ])("%s", async (_, to, planned, revision) => {
      const row = saved(await send({ ...move, to }));
      expect(row).toStrictEqual({
        ...initial,
        revision,
        occurrences: [{ ...initial.occurrences[0], planned }, initial.occurrences[1]],
      });
      expect(saved(await peer({ ...read, expectedRevision: revision }))).toStrictEqual(row);
    });

    it("rejects a stale move and returns the original receipt after a later commit", async () => {
      const first = saved(await send(move));
      await rejected(peer, { ...move, mutationId: crypto.randomUUID() }, "stale_revision", first);
      const current = saved(await peer({ ...capture, expectedRevision: 1 }));
      expect(saved(await peer(move))).toStrictEqual(first);
      await rejected(send, { ...move, to: "2032-01-12" }, "mutation_conflict", current);
      expect(saved(await send(read))).toStrictEqual(current);
    });

    it("remembers a same-day move without consuming a revision", async () => {
      const noChange = { ...move, to: move.from };
      expect(saved(await send(noChange))).toStrictEqual(initial);
      const current = saved(await peer(capture));
      expect(current.revision).toBe(1);
      expect(saved(await peer(noChange))).toStrictEqual(initial);
      await rejected(send, move, "mutation_conflict", current);
    });

    it("keeps receipts and record ownership separate across bound repositories", async () => {
      const second = {
        ...initial,
        repositoryId: crypto.randomUUID(),
        topicIds: [crypto.randomUUID()],
        tasks: [],
        occurrences: [],
      };
      const other = await open(structuredClone(second));
      const first = saved(await send(capture));
      await rejected(other.send, capture, "out_of_scope", second);
      await rejected(other.peer, move, "out_of_scope", second);
      const next = saved(await other.send({ ...capture, topicId: second.topicIds[0] }));
      expect(next.repositoryId).toBe(second.repositoryId);
      expect(next.meetings[0].id).not.toBe(first.meetings[0].id);
      expect(saved(await peer(capture))).toStrictEqual(first);
      expect(saved(await other.peer(read))).toStrictEqual(next);
    });
  });
}
