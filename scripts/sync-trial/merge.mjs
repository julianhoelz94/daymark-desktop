/** @file Resolve field changes on the peers. Remote services receive authenticated opaque payloads. */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Protect a generated change using a fresh nonce and authenticate its visible routing information.
 * @param {Buffer} key - Shared 256-bit trial key retained only by the two peers.
 * @param {object} header - Public change and repository identifiers.
 * @param {object} change - Private field mutation and ancestry.
 * @returns JSON-safe envelope carrying nonce, tag and ciphertext.
 */
export function encrypt(key, header, change) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const body = Buffer.concat([cipher.update(JSON.stringify(change), "utf8"), cipher.final()]);
  return { header, data: Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64") };
}

/**
 * Authenticate both metadata and content before decoding a change.
 * @param {Buffer} key - Paired in-memory trial key.
 * @param {object} envelope - Untrusted record fetched from the service.
 * @returns Parsed field change.
 * @throws On wrong key, malformed content or tampering.
 */
export function decrypt(key, envelope) {
  const bytes = Buffer.from(envelope.data, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(JSON.stringify(envelope.header)));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
}

/**
 * Express a changed paragraph as a single replacement over Unicode code points.
 * @param {string[]} base - Original paragraph as code points.
 * @param {string} text - Proposed whole paragraph.
 * @returns Replacement text and half-open interval.
 */
function span(base, text) {
  const next = Array.from(text);
  let start = 0,
    end = base.length,
    right = next.length;
  while (start < end && base[start] === next[start]) start++;
  while (end > start && right > start && base[end - 1] === next[right - 1]) {
    end--;
    right--;
  }
  return { start, end, text: next.slice(start, right) };
}

/**
 * Combine only edits separated by unchanged context on the same baseline.
 * @param {object[]} tips - Concurrent edits with their original and proposed text.
 * @returns {string | undefined} Combined paragraph or undefined if review is required.
 */
function combine(tips) {
  if (tips.length !== 2 || tips[0].before !== tips[1].before) return;
  const base = Array.from(tips[0].before);
  const [left, right] = tips.map((change) => span(base, change.value)).sort((a, b) => a.start - b.start);
  if (left.end >= right.start) return;
  for (const edit of [right, left]) base.splice(edit.start, edit.end - edit.start, ...edit.text);
  return base.join("");
}

/**
 * Keep every competing value until a later change references it as a parent.
 * @param {object} state - Paired base, confirmed changes and pending local edits.
 * @param {Buffer} key - Peer key for authenticating both sources.
 * @returns Current view and active field change IDs for the next local edit.
 */
export function project(state, key) {
  const view = structuredClone(state.base);
  const parents = {};
  const edits = [...state.log, ...state.queue].map((event) => ({
    id: event.header.id,
    ...decrypt(key, event),
  }));
  const consumed = new Set(edits.flatMap((edit) => edit.parents));
  for (const name of ["reply", "action"]) {
    view[name === "reply" ? "replies" : "actions"] = edits
      .filter((edit) => edit.field === name)
      .map((edit) => edit.value)
      .sort();
  }
  for (const field of ["planned", "deadline", "paragraph"]) {
    const tips = edits.filter((edit) => edit.field === field && !consumed.has(edit.id));
    if (!tips.length) continue;
    parents[field] = tips.map((edit) => edit.id).sort();
    const values = [...new Set(tips.map((edit) => edit.value))].sort();
    const merged = values.length === 1 ? values[0] : field === "paragraph" ? combine(tips) : undefined;
    if (merged === undefined) view.conflicts[field] = values;
    else view[field] = merged;
  }
  return { view, parents };
}
