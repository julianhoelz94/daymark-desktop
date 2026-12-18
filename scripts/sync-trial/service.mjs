/** @file Disposable loopback model of an ordered encrypted log and conditional WebDAV resources. */

import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { isDeepStrictEqual } from "node:util";

/**
 * Reject a different repository, history or shared ancestor before automatic delivery.
 * @param {object} local - Expected lineage tuple.
 * @param {object} remote - Offered lineage tuple.
 * @throws On mismatch, even if revisions happen to agree.
 */
export function verifyIdentity(local, remote) {
  if (!isDeepStrictEqual(local, remote)) throw Error("history_mismatch");
}

/**
 * Commit to the complete confirmed prefix, even when two peers have the same revision number.
 * @param {object[]} events - Ordered authenticated envelopes.
 * @returns {string} SHA-256 digest of the trial JSON encoding.
 */
export function anchor(events) {
  return createHash("sha256").update(JSON.stringify(events)).digest("hex");
}

/**
 * Admit a unique change once. A replay returns its original sequence number.
 * @param {object} repository - Volatile ordered records.
 * @param {object} packet - Candidate change and expected revision.
 * @returns Response code and receipt or rejection code.
 */
function append(repository, packet) {
  const { identity, log } = repository;
  const { event, revision } = packet;
  if (!isDeepStrictEqual(identity, event.header.identity)) return [409, "history_mismatch"];
  if (revision > log.length || packet.anchor !== anchor(log.slice(0, revision)))
    return [409, "history_mismatch"];
  const index = log.findIndex((item) => item.header.id === event.header.id);
  if (index >= 0) {
    if (!isDeepStrictEqual(log[index], event)) return [409, "mutation_conflict"];
    return [200, index + 1];
  }
  if (revision !== log.length) return [409, "stale_revision"];
  log.push(event);
  return [201, log.length];
}

/**
 * Model GET and conditional PUT with strong tags and deliberate faults for the capability test.
 * @param {Map} files - Temporary remote objects.
 * @param {object} request - HTTP method, path and precondition headers.
 * @param {object} body - Replacement snapshot.
 * @param {string} fault - Deliberate server defect, if any.
 * @returns Status code, resource and tag.
 */
function webdav(files, request, body, fault) {
  const { url, method, headers } = request;
  const current = files.get(url);
  if (method === "GET") return current ? [200, current.body, current.tag] : [404];
  const create = headers["if-none-match"] === "*";
  if (create && current && fault !== "ignore-create") return [412];
  if (!create && (!current || headers["if-match"] !== current.tag) && fault !== "ignore-match")
    return [412];
  const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const tag = (fault === "weak" ? "W/" : "") + '"' + hash + '"';
  files.set(url, { tag, body });
  return [current ? 204 : 201, undefined, tag];
}

/**
 * Exercise both failed preconditions and independently read back the surviving version.
 * @param {Function} request - Fixed-origin client.
 * @throws If live synchronization must be disabled.
 */
async function probe(request) {
  const create = { "If-None-Match": "*" };
  const first = await request("PUT", "/probe", 1, create);
  if (first.status !== 201 || !/^"[^"]+"$/.test(first.tag)) throw Error("backup_only");
  const duplicate = await request("PUT", "/probe", 2, create);
  if (duplicate.status !== 412) throw Error("backup_only");
  const match = { "If-Match": first.tag };
  const next = await request("PUT", "/probe", 2, match);
  const stale = await request("PUT", "/probe", 3, match);
  const read = await request("GET", "/probe");
  if (
    next.status !== 204 ||
    next.tag === first.tag ||
    stale.status !== 412 ||
    read.body !== 2 ||
    read.tag !== next.tag
  )
    throw Error("backup_only");
}

/**
 * Start a private trial endpoint on an ephemeral loopback port and register cleanup.
 * @param {object} t - Node test context.
 * @param {string} mode - Hosted delta log or WebDAV snapshot.
 * @param {object} identity - Shared synthetic repository, history and baseline.
 * @param {string} fault - Optional broken behavior for capability tests.
 * @returns Bound local HTTP client, capability probe and cumulative body-byte meter.
 */
export async function localService(t, mode, identity, fault = "") {
  const repository = { identity, log: [] };
  const files = new Map();
  let total = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const body = raw.length ? JSON.parse(raw) : undefined;
    const [status, data, tag] =
      mode === "webdav"
        ? webdav(files, req, body, fault)
        : req.method === "POST"
          ? append(repository, body)
          : since(repository, Number(req.url.slice(1)));
    const text = JSON.stringify(data) ?? "";
    total += raw.length + Buffer.byteLength(text);
    res.writeHead(status, tag ? { ETag: tag } : {});
    res.end(text);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  /**
   * Exchange one generated JSON payload on the fixed local origin. Never follow redirects.
   * @param {string} method - GET, POST or PUT.
   * @param {string} path - Local resource path.
   * @param {object} body - Plain metadata and encrypted records.
   * @param {object} headers - Conditional request headers.
   * @returns Body, status and validator.
   */
  async function request(method, path, body, headers) {
    const response = await fetch(origin + path, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    const text = await response.text();
    return {
      status: response.status,
      tag: response.headers.get("etag"),
      body: text ? JSON.parse(text) : undefined,
    };
  }
  return { request, probe: () => probe(request), bytes: () => total };
}

/**
 * Give a returning peer only its missing suffix and an anchor for the requested prefix.
 * @param {object} repository - Ordered encrypted events.
 * @param {number} offset - Previously confirmed position.
 * @returns Status and authenticated-event references for the requested position.
 */
function since({ identity, log }, offset) {
  if (offset > log.length) return [409, "history_mismatch"];
  return [200, { identity, anchor: anchor(log.slice(0, offset)), log: log.slice(offset) }];
}
