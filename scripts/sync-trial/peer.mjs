/** @file Persist independent client queues, verified history and acknowledgement state across restarts. */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { decrypt, encrypt, project } from "./merge.mjs";
import { anchor, localService, verifyIdentity } from "./service.mjs";

/**
 * Add only authentic, unique changes for this repository. Leave the durable queue intact on error.
 * @param {object} state - Last confirmed history and any unsent changes.
 * @param {object[]} log - Complete candidate history.
 * @param {Buffer} key - Paired content key.
 * @returns Confirmed local change IDs in the new history.
 */
function validate(state, log, key) {
  if (!isDeepStrictEqual(state.log, log.slice(0, state.log.length))) throw Error("history_mismatch");
  const seen = new Map();
  for (const event of log) {
    verifyIdentity(state.identity, event.header.identity);
    if (seen.has(event.header.id)) throw Error("duplicate_change");
    decrypt(key, event);
    seen.set(event.header.id, event);
  }
  for (const pending of state.queue) {
    const saved = seen.get(pending.header.id);
    if (saved && !isDeepStrictEqual(saved, pending)) throw Error("mutation_conflict");
  }
  return state.queue.filter((event) => seen.has(event.header.id)).map((event) => event.header.id);
}

/**
 * Create a peer over its own synthetic state file. The trial passes the key back on restart.
 * @param {string} file - Unique disposable peer state.
 * @param {object} connection - Paired transport, lineage and ephemeral key.
 * @param {object} state - Initial local state or the last saved state after restart.
 * @returns Peer changes, explicit acknowledgement and delivery operations.
 */
function peer(file, connection, state = JSON.parse(readFileSync(file, "utf8"))) {
  const { identity, key, service, mode } = connection;
  const snapshot = mode === "webdav";

  /** Persist the queue and confirmed cursor together for process restart simulation. */
  function save() {
    writeFileSync(file + ".pending", JSON.stringify(state));
    renameSync(file + ".pending", file);
  }

  /**
   * Record a local change over the field versions this peer has seen.
   * @param {string} field - One scalar, paragraph or append-only item.
   * @param {string} value - New value.
   * @param {boolean} choice - Whether the user explicitly resolved a conflict.
   */
  function edit(field, value, choice = false) {
    const { view, parents } = project(state, key);
    const conflict = view.conflicts[field];
    if (conflict && !choice) throw Error("resolution_required");
    if (choice && !conflict?.includes(value)) throw Error("invalid_resolution");
    const header = { id: randomUUID(), device: state.device, identity };
    const target = ["planned", "deadline"].includes(field) ? state.occurrence : state.point;
    state.queue.push(
      encrypt(key, header, { field, target, value, before: view[field], parents: parents[field] ?? [] }),
    );
    save();
  }

  /**
   * Submit the oldest pending change without recording the response yet.
   * @returns Receipt for this exact change and its position.
   * @throws On stale revision, wrong history or a conflicting change identifier.
   */
  async function send() {
    verifyIdentity(identity, state.identity);
    validate(state, state.log, key);
    const event = state.queue[0];
    const revision = state.log.length;
    const response = snapshot
      ? await service.request(
          "PUT",
          "/snapshot",
          { identity, log: [...state.log, event] },
          { "If-Match": state.tag },
        )
      : await service.request("POST", "/changes", { event, revision, anchor: anchor(state.log) });
    if (response.status === 412) throw Error("stale_revision");
    if (response.status >= 400) throw Error(response.body);
    return { id: event.header.id, revision: snapshot ? revision + 1 : response.body, tag: response.tag };
  }

  /**
   * Ignore duplicate acknowledgements and never advance the cursor for a different queued item.
   * @param {object} receipt - Delayed or current acknowledgement.
   */
  function confirm(receipt) {
    if (state.receipts.includes(receipt.id)) return;
    if (receipt.id !== state.queue[0]?.header.id || receipt.revision !== state.log.length + 1)
      throw Error("bad_receipt");
    state.log.push(state.queue.shift());
    state.receipts.push(receipt.id);
    state.tag = receipt.tag;
    save();
  }

  /** Verify remote history before reconciling changes committed without a received response. */
  async function pull() {
    const { body, tag, status } = await service.request(
      "GET",
      snapshot ? "/snapshot" : "/" + state.log.length,
    );
    if (status !== 200) throw Error("history_mismatch");
    verifyIdentity(state.identity, body.identity);
    if (!snapshot && body.anchor !== anchor(state.log)) throw Error("history_mismatch");
    const log = snapshot ? body.log : state.log.concat(body.log);
    const accepted = validate(state, log, key);
    state.receipts.push(...accepted);
    state.queue = state.queue.filter((event) => !accepted.includes(event.header.id));
    state.log = log;
    state.tag = tag;
    save();
  }

  /** Catch up after a stale write, without retrying incompatible histories indefinitely. */
  async function sync() {
    let retries = 0;
    while (state.queue.length) {
      try {
        confirm(await send());
      } catch (error) {
        if (error.message !== "stale_revision" || ++retries > 5) throw error;
        await pull();
      }
    }
    await pull();
  }

  save();
  return {
    state,
    edit,
    send,
    confirm,
    pull,
    sync,
    view: () => project(state, key).view,
    restart: () => peer(file, connection),
    resolve: (field, value) => edit(field, value, true),
  };
}

/**
 * Pair two generated devices with one fictional meeting point and one planned occurrence.
 * @param {object} t - Test context for deleting generated files and stopping the loopback server.
 * @param {string} mode - Hosted delta exchange or conditional WebDAV snapshot exchange.
 * @returns Two offline-capable clients and a body-byte meter.
 */
export async function openPair(t, mode) {
  mkdirSync("dist", { recursive: true });
  const dir = mkdtempSync(resolve("dist/sync-trial-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const initial = {
    point: randomUUID(),
    occurrence: randomUUID(),
    base: {
      planned: "2032-01-02",
      deadline: "2032-01-07",
      paragraph: "Check amber glass.",
      replies: [],
      actions: [],
      conflicts: {},
    },
  };
  const identity = {
    repository: randomUUID(),
    history: randomUUID(),
    base: createHash("sha256").update(JSON.stringify(initial)).digest("hex"),
  };
  const service = await localService(t, mode, identity);
  if (mode === "webdav") {
    await service.probe();
    const response = await service.request(
      "PUT",
      "/snapshot",
      { identity, log: [] },
      { "If-None-Match": "*" },
    );
    if (response.status !== 201) throw Error("backup_only");
  }
  const connection = { mode, identity, service, key: randomBytes(32) };
  const [a, b] = ["a", "b"].map((name) =>
    peer(join(dir, name + ".json"), connection, {
      ...structuredClone(initial),
      device: randomUUID(),
      identity: structuredClone(identity),
      log: [],
      queue: [],
      receipts: [],
    }),
  );
  await Promise.all([a.pull(), b.pull()]);
  return { a, b, service };
}
