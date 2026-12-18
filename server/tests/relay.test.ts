/** @file Verify auth, publication order, recovery, deduplication and interrupted transfers. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { service } from "../src/http.ts";
import { hash } from "../src/validate.ts";
import { cluster } from "./postgres.ts";
import { identity } from "./identity.ts";
import type { Pool } from "pg";

/** Activate a disposable, loopback-only deployment.
 * @param db - Private PostgreSQL database.
 * @param issuer - Local identity fixture.
 * @returns Server controls and relay request function.
 */
async function fixture(db: Pool, issuer: Awaited<ReturnType<typeof identity>>) {
  const app = service(db, issuer.policy);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const origin = "http://127.0.0.1:" + (app.address() as AddressInfo).port;
  const session = await issuer.token();
  const config = await (await fetch(origin + "/v1/config")).json();
  assert.deepEqual(Object.keys(config).sort(), ["audience", "client", "issuer"]);
  const malformed = await fetch(origin + "/v1/relay", {
    method: "POST",
    headers: { authorization: "Bearer " + session, "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {});
  /** Exercise the public HTTP boundary without reading any machine credentials.
   * @param local - Opaque client context.
   * @param action - Specific operation.
   * @param code - Expected response status.
   * @param token - Optional invalid credential.
   * @returns Parsed response.
   */
  async function send(local: Peer, action: Record<string, unknown>, code = 200, token = session) {
    const { secret, ...scope } = local;
    const response = await fetch(origin + "/v1/relay", {
      method: "POST",
      headers: {
        "X-Daymark-Key": secret,
        authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...scope, ...action }),
    });
    assert.equal(response.status, code, String(action.kind));
    return await response.json();
  }
  return { send, app };
}

/** One installation with its own secret, cursor and epoch. */
type Peer = ReturnType<typeof peer>;
/** A fresh local credential per device.
 * @param initial - Existing repository scope.
 * @returns Unpaired installation.
 */
function peer(initial?: { repository: string; history: string }) {
  return {
    repository: initial?.repository ?? randomUUID(),
    history: initial?.history ?? randomUUID(),
    protocol: 1,
    device: randomUUID(),
    epoch: null as string | null,
    cursor: 0,
    secret: randomBytes(32).toString("hex"),
  };
}
/** Produce an opaque payload.
 * @param length - Fixture length.
 * @returns Upload envelope.
 */
function chunk(length = 200) {
  const bytes = randomBytes(length);
  return { kind: "put", hash: hash(bytes).toString("hex"), bytes: bytes.toString("base64") };
}
/** A complete atomic operation.
 * @param part - Uploaded manifest fragment.
 * @returns Wire request.
 */
function change(part: ReturnType<typeof chunk>) {
  return { kind: "publish", ids: [randomUUID()], chunks: [part.hash], resources: [] as string[] };
}
/** Bound test transport. */
type Send = Awaited<ReturnType<typeof fixture>>["send"];

/** Reject wrong identities and require a second, active device to consent.
 * @param send - HTTP transport.
 * @param provider - Test account.
 * @returns Two active peer identities.
 */
async function pair(send: Send, provider: Awaited<ReturnType<typeof identity>>) {
  const a = peer(),
    b = peer(a),
    request = { kind: "pair" };
  for (const override of [{ aud: "wrong" }, { exp: 1 }, { iss: "other" }])
    await send(a, request, 401, await provider.token(override));
  for (const override of [{ sub: "other" }, { client_id: "other" }, { scope: "openid" }])
    await send(a, request, 403, await provider.token(override));
  await send(a, request, 401, "invalid");
  await send(a, { ...request, protocol: 2 }, 400);
  const create = await send(a, request);
  a.epoch = create.epoch;
  assert.equal(create.state, "active");
  const pending = await send(b, request);
  assert.equal(pending.state, "pending");
  b.epoch = pending.epoch;
  await send(b, { kind: "pull" }, 403);
  await send(b, { kind: "approve", target: b.device }, 403);
  await send({ ...a, secret: b.secret }, { kind: "pull" }, 403);
  await send({ ...a, repository: randomUUID() }, { kind: "pull" }, 403);
  await send({ ...a, history: randomUUID() }, { kind: "pull" }, 409);
  await send({ ...a, cursor: 1 }, { kind: "pull" }, 409);
  await send(a, { kind: "approve", target: a.device }, 403);
  const result = await send(a, { kind: "approve", target: b.device });
  assert.equal(result.devices.length, 2);
  assert.equal((await send(b, request)).state, "active");
  await send(b, { kind: "devices" });
  return { a, b };
}

/** Simulate concurrent deliveries and missing attachments on a single sequence.
 * @param send - HTTP transport.
 * @param a - First peer.
 * @param b - Second peer.
 */
async function ordering(send: Send, a: Peer, b: Peer) {
  const one = chunk(),
    two = chunk(),
    left = change(one),
    right = change(two);
  await send(a, left, 422);
  await send(a, { ...one, bytes: two.bytes }, 422);
  await send(a, { kind: "get", hash: one.hash }, 404);
  await Promise.all([send(a, one), send(b, two), send(a, one)]);
  await send(a, { ...left, resources: [chunk().hash] }, 422);
  assert.equal((await send(a, { kind: "pull" })).next, null);
  const receipts = await Promise.all([send(a, left), send(b, right), send(a, left)]);
  assert.equal(receipts[0].accepted, receipts[2].accepted);
  assert.notEqual(receipts[0].accepted, receipts[1].accepted);
  await send(a, { ...left, chunks: [two.hash] }, 409);
  await send(a, { ...left, resources: [two.hash] }, 409);
  const other = randomUUID();
  assert.deepEqual((await send(a, { kind: "missing", ids: [...left.ids, other] })).missing, [other]);
  for (let n = 1; n <= 2; n++) {
    const { next } = await send(b, { kind: "pull" });
    assert.equal(next.cursor, n);
    const original = next.chunks[0] === one.hash ? one : two;
    assert.equal((await send(b, { kind: "get", hash: next.chunks[0] })).bytes, original.bytes);
    b.cursor = next.cursor;
  }
}

/** Measure warm transfers separately from initial catch-up and large objects.
 * @param send - HTTP transport.
 * @param a - Producer.
 * @param b - Consumer.
 */
async function timing(send: Send, a: Peer, b: Peer) {
  const warm: number[] = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    const item = chunk(1400);
    await send(a, item);
    await send(a, change(item));
    const { next } = await send(b, { kind: "pull" });
    assert.equal((await send(b, { kind: "get", hash: next.chunks[0] })).bytes, item.bytes);
    b.cursor = next.cursor;
    warm.push(performance.now() - start);
  }
  const cold = performance.now();
  for (let cursor = 0; cursor < b.cursor; cursor++) {
    const { next } = await send({ ...a, cursor }, { kind: "pull" });
    await send(a, { kind: "get", hash: next.chunks[0] });
  }
  const large = performance.now();
  const resource = chunk(524288);
  await send(a, resource);
  const manifest = chunk();
  await send(a, manifest);
  await send(a, { ...change(manifest), resources: [resource.hash] });
  assert.equal((await send(b, { kind: "get", hash: resource.hash })).bytes, resource.bytes);
  console.log("Loopback HTTP milliseconds", {
    p95: warm.sort((x, y) => x - y)[28],
    catchUp32: large - cold,
    chunk512KiB: performance.now() - large,
  });
}

test("single-owner relay and independent database recovery", async (t) => {
  const db = await cluster();
  let snapshot: Pool | undefined;
  t.after(async () => {
    await snapshot?.end();
    await db.close();
  });
  const provider = await identity();
  const { send, app } = await fixture(db.pool, provider);
  t.after(() => {
    app.close();
  });
  const { a, b } = await pair(send, provider);
  await ordering(send, a, b);
  assert.equal((await db.pool.query("SELECT COUNT(*) FROM relay_chunk")).rows[0].count, "2");
  const copy = await db.copy();
  snapshot = copy;
  await timing(send, a, b);
  await send(a, { kind: "revoke", target: b.device });
  await send(b, { kind: "pair" }, 403);
  await send(b, { kind: "pull" }, 403);
  await send(b, chunk(), 403);
  await send(a, { kind: "approve", target: b.device }, 403);
  await copy.query("UPDATE relay_repository SET epoch=gen_random_uuid()");
  const restored = await fixture(copy, provider);
  t.after(() => {
    restored.app.close();
  });
  await restored.send(a, chunk(), 409);
  await restored.send(a, { kind: "pair" }, 409);
  await restored.send({ ...a, epoch: null, cursor: 0 }, { kind: "pair" }, 409);
  assert.equal((await copy.query("SELECT COUNT(*) FROM relay_delivery")).rows[0].count, "2");
});
