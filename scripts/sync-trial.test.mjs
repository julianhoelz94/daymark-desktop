/** @file Replay offline changes on two isolated peers against disposable loopback services. */

import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openPair } from "./sync-trial/peer.mjs";
import { anchor, localService } from "./sync-trial/service.mjs";
import { decrypt, encrypt } from "./sync-trial/merge.mjs";

const seed = Number(process.env.DAYMARK_SEED ?? randomInt(2 ** 32));
assert(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32);
console.log("Sync trial DAYMARK_SEED=" + seed);
const note = "Reply " + seed;
const draft = "Check amber glass.";
const base = {
  planned: "2032-01-02",
  deadline: "2032-01-07",
  paragraph: draft,
  replies: [],
  actions: [],
  conflicts: {},
};
const traces = [
  [
    "reply and Friday-to-Monday move",
    ["reply", note],
    ["planned", "2032-01-05"],
    { replies: [note], planned: "2032-01-05" },
  ],
  ["independent replies", ["reply", note], ["reply", note + "B"], { replies: [note, note + "B"] }],
  [
    "different deadlines",
    ["deadline", "2032-01-08"],
    ["deadline", "2032-01-09"],
    { conflicts: { deadline: ["2032-01-08", "2032-01-09"] } },
  ],
  [
    "disjoint edits in one paragraph",
    ["paragraph", "Check green glass."],
    ["paragraph", "Check amber lamps."],
    { paragraph: "Check green lamps." },
  ],
  [
    "overlapping paragraph edits",
    ["paragraph", "Check green glass."],
    ["paragraph", "Check red glass."],
    { conflicts: { paragraph: ["Check green glass.", "Check red glass."] } },
  ],
];

/**
 * Reconnect in the seeded order. Inspect both devices independently after replay and restart.
 * @param {object} pair - Two isolated stores that know the same baseline.
 * @param {object} changes - Expected differences written independently of the merge function.
 * @param {number} order - Seed selecting the first peer to reconnect.
 */
async function converge(pair, changes, order) {
  const [first, second] = order % 2 ? [pair.a, pair.b] : [pair.b, pair.a];
  await first.sync();
  await second.sync();
  await first.pull();
  for (const peer of [first, second]) {
    const recovered = peer.restart();
    assert.deepEqual(recovered.view(), { ...base, ...changes });
    assert.equal(recovered.state.queue.length, 0);
    assert.deepEqual(recovered.state.log, peer.state.log);
  }
}

for (const mode of ["hosted", "webdav"]) {
  for (const [i, [name, left, right, expected]] of traces.entries()) {
    test(mode + " " + name, async (t) => {
      const pair = await openPair(t, mode);
      const offline = pair.service.bytes();
      pair.a.edit(...left);
      pair.b.edit(...right);
      assert.equal(pair.service.bytes(), offline);
      assert.equal(pair.a.state.log.length, 0);
      assert.equal(pair.b.state.log.length, 0);
      await converge(pair, expected, seed + i);
      if (expected.conflicts) {
        const [field, chosen] = left;
        const restarted = pair.a.restart();
        assert.throws(() => restarted.edit(field, chosen), /resolution_required/);
        restarted.resolve(field, chosen);
        await converge({ ...pair, a: restarted }, { [field]: chosen }, seed + i + 1);
      }
    });
  }

  test(mode + " lost commit response, stale revision, replay and delayed duplicate", async (t) => {
    const pair = await openPair(t, mode);
    pair.a.edit("action", note);
    pair.b.edit("reply", note + "B");
    const delayed = await pair.a.send();
    pair.a = pair.a.restart();
    assert.throws(() => pair.a.confirm({ ...delayed, id: "wrong" }), /bad_receipt/);
    assert.equal(pair.a.state.queue.length, 1);
    await assert.rejects(pair.b.send(), /stale_revision/);
    await pair.b.sync();
    await pair.a.sync();
    await delay(1 + (seed % 7));
    pair.a.confirm(delayed);
    pair.a.confirm(delayed);
    await converge(pair, { actions: [note], replies: [note + "B"] }, seed);
    assert.equal(pair.a.state.log.length, 2);
    assert.equal(pair.a.state.receipts.length, 1);
  });

  test(mode + " deadline collision after concurrent reply and plan", async (t) => {
    const pair = await openPair(t, mode);
    pair.a.edit("reply", note);
    pair.b.edit("planned", "2032-01-05");
    const merged = { replies: [note], planned: "2032-01-05" };
    await converge(pair, merged, seed);
    pair.a.edit("deadline", "2032-01-08");
    pair.b.edit("deadline", "2032-01-09");
    await converge(pair, { ...merged, conflicts: { deadline: ["2032-01-08", "2032-01-09"] } }, seed + 1);
    pair.b = pair.b.restart();
    pair.b.resolve("deadline", "2032-01-09");
    await converge(pair, { ...merged, deadline: "2032-01-09" }, seed);
  });

  test(mode + " equal revisions with different history must stop", async (t) => {
    const { a, b } = await openPair(t, mode);
    a.edit("reply", note);
    await a.sync();
    await b.pull();
    b.state.log[0].header.id = "diverged";
    await assert.rejects(b.pull(), /history_mismatch/);
    assert.deepEqual(b.restart().view().replies, [note]);
  });

  test(mode + " identity and ancestry mismatches preserve unsent changes", async (t) => {
    for (const key of ["history", "repository", "base"]) {
      const { a } = await openPair(t, mode);
      a.edit("reply", note);
      a.state.identity[key] = "foreign";
      await assert.rejects(a.sync(), /history_mismatch/);
      await assert.rejects(a.pull(), /history_mismatch/);
      assert.equal(a.restart().state.queue.length, 1);
    }
  });

  test(mode + " measure normal commit, fresh pull and five-edit catch-up", async (t) => {
    const { a, b, service } = await openPair(t, mode);
    a.edit("planned", "2032-01-05");
    const start = service.bytes();
    const tick = performance.now();
    a.confirm(await a.send());
    const pushed = service.bytes();
    const pushMs = performance.now() - tick;
    await b.pull();
    const pulled = service.bytes();
    for (let i = 0; i < 5; i++) a.edit("reply", note + i);
    await a.sync();
    const backlog = service.bytes();
    const secondTick = performance.now();
    await b.pull();
    const catchupMs = performance.now() - secondTick;
    assert.equal(b.view().replies.length, 5);
    assert.equal(b.view().planned, "2032-01-05");
    console.log(
      mode,
      "body bytes, commit",
      pushed - start,
      "fresh pull",
      pulled - pushed,
      "five-edit catch-up",
      service.bytes() - backlog,
      "commit ms",
      pushMs.toFixed(2),
      "catch-up ms",
      catchupMs.toFixed(2),
    );
  });
}

test("A hosted ID replay cannot change the original payload", async (t) => {
  const { a, service } = await openPair(t, "hosted");
  a.edit("reply", note);
  await a.send();
  const event = { ...a.state.queue[0], data: "replacement" };
  const response = await service.request("POST", "/changes", { event, revision: 0, anchor: anchor([]) });
  assert.equal(response.status, 409);
  assert.equal(response.body, "mutation_conflict");
  await a.sync();
  assert.deepEqual(a.view().replies, [note]);
});

test("WebDAV refuses live sync after ignored conditions or weak tags", async (t) => {
  for (const fault of ["ignore-create", "ignore-match", "weak"]) {
    const service = await localService(t, "webdav", {}, fault);
    await assert.rejects(service.probe(), /backup_only/);
  }
});

test("An encrypted change conceals content and authenticates metadata and payload", () => {
  const key = randomBytes(32);
  const event = encrypt(key, { device: "west", history: "trial" }, { value: note });
  assert(!JSON.stringify(event).includes(note));
  assert.deepEqual(decrypt(key, event), { value: note });
  assert.throws(() => decrypt(randomBytes(32), event));
  assert.throws(() => decrypt(key, { ...event, header: { ...event.header, device: "east" } }));
  const data = Buffer.from(event.data, "base64");
  data[0] ^= 1;
  assert.throws(() => decrypt(key, { ...event, data: data.toString("base64") }));
});
