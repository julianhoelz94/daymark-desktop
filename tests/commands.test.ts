/** @file Exercise the v1 command boundary using the in-memory reference implementation. */
import { expect, it } from "vitest";
import { bindCommands } from "../src/controllers/commands";
import { emptySnapshot, ReferenceRepository } from "../src/prototype/command-repository";
import { commandCases } from "./support/command-cases";
import { fixtureFactory, newSeed } from "./support/fixtures";

commandCases("v1 in-memory reference", (initial) => {
  const repository = new ReferenceRepository(initial);
  return { send: bindCommands(repository), peer: bindCommands(repository) };
});

it("reads the current repository without writing a revision", () => {
  const initial = emptySnapshot(crypto.randomUUID(), [crypto.randomUUID()]);
  const send = bindCommands(new ReferenceRepository(initial));
  expect(send({ version: 1, kind: "read" })).toEqual({ version: 1, ok: true, snapshot: initial });
});

it("isolates constructor input, command drafts, read results and replay receipts", () => {
  const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
  console.log("DAYMARK_SEED=" + seed);
  const sample = fixtureFactory(seed)();
  const topicId = crypto.randomUUID();
  const initial = emptySnapshot(crypto.randomUUID(), [topicId]);
  const send = bindCommands(new ReferenceRepository(initial));
  initial.topicIds.length = 0;
  const draft = {
    version: 1,
    kind: "capture",
    expectedRevision: 0,
    mutationId: crypto.randomUUID(),
    topicId,
    meeting: sample.meeting,
    action: { title: sample.task, planned: [sample.planned] },
  };
  const retry = structuredClone(draft);
  const result = send(draft);
  if (!result.ok) throw Error(result.error.code);
  const expected = structuredClone(result);
  draft.action.planned.length = 0;
  result.snapshot.occurrences[0].planned.length = 0;
  const read = send({ version: 1, kind: "read" });
  expect(read).toStrictEqual(expected);
  if (!read.ok) throw Error(read.error.code);
  read.snapshot.links.length = 0;
  const replay = send(retry);
  expect(replay).toStrictEqual(expected);
  if (!replay.ok) throw Error(replay.error.code);
  replay.snapshot.tasks.length = 0;
  expect(send(retry)).toStrictEqual(expected);
  expect(send({ version: 1, kind: "read" })).toStrictEqual(expected);
});
