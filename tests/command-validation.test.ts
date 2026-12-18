/** @file Check untrusted command fields and deterministic retry payloads independently of storage. */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { parseCommand } from "../src/services/command-validation";
import { fixtureFactory, newSeed } from "./support/fixtures";

const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
console.log("DAYMARK_SEED=" + seed);
const draft = fixtureFactory(seed)();
const write = { version: 1, expectedRevision: 0, mutationId: randomUUID() };
const capture = { ...write, kind: "capture", topicId: randomUUID(), meeting: draft.meeting };
const move = {
  ...write,
  kind: "move",
  taskId: randomUUID(),
  occurrenceId: randomUUID(),
  from: draft.planned,
  to: draft.due,
};

it("accepts a read with or without a revision and a meeting without a reply or action", () => {
  const read = { version: 1, kind: "read" };
  expect(parseCommand(read)).toStrictEqual(read);
  expect(parseCommand({ ...read, expectedRevision: 0 })).toStrictEqual({ ...read, expectedRevision: 0 });
  expect(parseCommand(capture)).toStrictEqual(capture);
  const unanswered = { ...capture, point: { text: draft.task } };
  expect(parseCommand(unanswered)).toStrictEqual(unanswered);
});

it("normalizes omitted action dates without requiring a point", () => {
  const action = { title: draft.task };
  const expected = { ...capture, action: { ...action, planned: [], due: null } };
  expect(parseCommand({ ...capture, action })).toStrictEqual(expected);
  expect(parseCommand(expected)).toStrictEqual(expected);
});

it("canonicalizes nested keys and plan sets without mutating the caller's draft", () => {
  const agendaTaskId = randomUUID();
  const point = { text: draft.meeting, reply: draft.reply, agendaTaskId };
  const action = { title: draft.task, planned: ["2032-02-29", "2032-03-01"], due: "2032-02-28" };
  const first = { ...capture, point, action };
  const alternate = {
    action: {
      due: action.due,
      planned: Object.freeze(["2032-03-01", "2032-02-29", "2032-02-29"]),
      title: " " + draft.task,
    },
    point: { agendaTaskId, reply: draft.reply + " ", text: "\t" + draft.meeting },
    meeting: draft.meeting + "\n",
    topicId: capture.topicId,
    kind: "capture",
    expectedRevision: 0,
    mutationId: write.mutationId,
    version: 1,
  };
  const before = structuredClone(alternate);
  const decoded = parseCommand(alternate);
  expect(decoded).toStrictEqual(first);
  expect(JSON.stringify(decoded)).toBe(JSON.stringify(parseCommand(first)));
  expect(alternate).toEqual(before);
});

it("accepts a move even when its destination equals its original day", () => {
  expect(parseCommand(move)).toStrictEqual(move);
  const same = { ...move, to: move.from };
  expect(parseCommand(same)).toStrictEqual(same);
  const limits = { ...move, from: "0001-01-01", to: "9999-12-31" };
  expect(parseCommand(limits)).toStrictEqual(limits);
});

it("distinguishes unsupported protocol versions from unknown command names", () => {
  expect(parseCommand({ version: 2, kind: "read" })).toBe("unsupported_version");
  expect(parseCommand({ version: 1, kind: "list" })).toBe("unknown_command");
});

it("rejects computed fields without running code from a supplied object or plan array", () => {
  let accesses = 0;
  const getter = {
    enumerable: true,
    get: () => {
      accesses++;
      return draft.planned;
    },
  };
  const command = Object.defineProperty({ ...move }, "from", getter);
  const planned = Object.defineProperty([], "0", getter);
  expect(parseCommand(command)).toBe("invalid_request");
  expect(parseCommand({ ...capture, action: { title: draft.task, planned } })).toBe("invalid_request");
  expect(accesses).toBe(0);
});

it.each(
  [
    null,
    undefined,
    true,
    "read",
    [],
    new Date(),
    {},
    { kind: "read" },
    { version: 1 },
    { version: "1", kind: "read" },
    { version: 1, kind: false },
    { ...move, [Symbol("extra")]: 1 },
    Object.defineProperty({ ...move }, "extra", { value: 1 }),
    Object.create({ version: 1, kind: "read" }),
    { version: 1, kind: "read", repositoryId: randomUUID() },
    { ...capture, expectedRevision: undefined },
    { ...capture, meeting: "\n " },
    { ...capture, topicId: 7 },
    { ...capture, mutationId: "A" + write.mutationId.slice(1) },
    { ...capture, topicId: capture.topicId.slice(0, 14) + "1" + capture.topicId.slice(15) },
    { ...capture, point: null },
    { ...capture, point: { text: draft.task, reply: " " } },
    { ...capture, point: { text: draft.task, agendaTaskId: "" } },
    { ...capture, point: { text: draft.task, repositoryId: randomUUID() } },
    { ...capture, action: [] },
    { ...capture, action: { title: 7 } },
    { ...capture, action: { title: draft.task, extra: true } },
    { ...capture, action: { title: draft.task, due: false } },
    { ...capture, action: { title: draft.task, planned: draft.planned } },
    { ...capture, action: { title: draft.task, planned: [null] } },
    { ...capture, action: { title: draft.task, planned: new Array(2) } },
    { ...move, path: "untrusted" },
    { ...move, occurrenceId: null },
    { ...move, taskId: " " },
    { ...move, to: 42 },
    { ...move, from: undefined },
  ].map((input) => ({ input })),
)("rejects malformed or out-of-contract fields in case %#", ({ input }) => {
  expect(parseCommand(input)).toBe("invalid_request");
});

it.each([-1, 0.1, "1", null, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
  "rejects revision %s without coercion",
  (expectedRevision) => {
    expect(parseCommand({ version: 1, kind: "read", expectedRevision })).toBe("invalid_request");
    expect(parseCommand({ ...move, expectedRevision })).toBe("invalid_request");
  },
);

it.each([
  "",
  "0000-01-01",
  "2025-02-29",
  "2032-02-30",
  "2032-2-29",
  "29.02.2032",
  "2032-02-29T00:00:00Z",
])("rejects invalid date strings in plans, deadlines and moves (%s)", (bad) => {
  expect(parseCommand({ ...capture, action: { title: draft.task, due: bad } })).toBe("invalid_date");
  expect(
    parseCommand({ ...capture, action: { title: draft.task, planned: [draft.planned, bad] } }),
  ).toBe("invalid_date");
  expect(parseCommand({ ...move, from: bad })).toBe("invalid_date");
  expect(parseCommand({ ...move, to: bad })).toBe("invalid_date");
});
