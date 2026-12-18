/** @file Compare closed synthetic repositories independently of the native command implementation. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { crc32, deflateSync } from "node:zlib";

/**
 * Encode one PNG chunk with an explicit length and checksum.
 * @param {string} type - Four-character PNG chunk type.
 * @param {Buffer} payload - Binary contents.
 * @returns {Buffer} Complete PNG chunk.
 */
function chunk(type, payload) {
  const output = Buffer.alloc(12 + payload.length);
  output.writeUInt32BE(payload.length);
  output.write(type, 4, "ascii");
  payload.copy(output, 8);
  output.writeUInt32BE(crc32(output.subarray(4, -4)), output.length - 4);
  return output;
}

/**
 * Generate a synthetic one-pixel image without reading the clipboard or personal files.
 * @param {number} seed - Determines the RGB color.
 * @returns {Buffer} Deterministic PNG bytes without metadata.
 */
function png(seed) {
  const row = Buffer.from([0, seed, seed >>> 8, seed >>> 16, 255]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.from("00000001000000010806000000", "hex")),
    chunk("IDAT", deflateSync(row, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Generate local form input. Identifiers remain assigned by the real SQLite worker.
 * @param {number} seed - Replayable positive integer supplied by the runner.
 * @returns {object} Values for the UI, including Friday, the next Monday and a separate deadline.
 */
export function fixture(seed) {
  assert(Number.isSafeInteger(seed) && seed > 0 && seed <= 0xffffffff, "Invalid synthetic seed");
  const image = png(seed);
  return {
    image: image.toString("base64"),
    hash: createHash("sha256").update(image).digest("hex"),
    bytes: image.length,
    topic: "Küste " + seed,
    meeting: "Hafen " + seed,
    renamed: "Büro " + seed,
    point: "Abfahrt " + seed,
    task: "Fähre prüfen " + seed,
    reply: "Grüße aus Köln " + seed + "\n" + "Die Fähre fährt über den Fluss. ".repeat(9).trim(),
    plan: "2032-01-02",
    moved: "2032-01-05",
    deadline: "2032-01-07",
  };
}

/**
 * Require the second meeting to own the sole point, reply, action and plan.
 * @param {DatabaseSync} db - Read-only closed fixture.
 * @param {object} data - Values originally entered in the UI.
 * @returns {string[]} Stable identities to compare on reopen or after restoring an independent copy.
 */
function checkRecords(db, data) {
  const counts = {
    topic: 1,
    meeting: 2,
    point: 1,
    reply: 1,
    task: 1,
    occurrence: 1,
    meeting_task: 1,
    planned_day: 1,
    resource_blob: 1,
    resource: 1,
    task_resource: 1,
  };
  for (const [table, count] of Object.entries(counts)) {
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM " + table).get().n,
      count,
      "Unexpected " + table + " count",
    );
  }
  const first = db.prepare("SELECT id FROM meeting WHERE title=?").get(data.meeting);
  const linked = db
    .prepare(
      `
    SELECT t.id AS topic, m.id AS meeting, p.id AS point, r.id AS reply,
           a.id AS task, o.id AS occurrence, l.id AS link, image.id AS image
    FROM meeting_task l JOIN meeting m ON m.id=l.meeting_id
    JOIN topic t ON m.topic_id=t.id
    JOIN point p ON p.meeting_id=m.id AND l.point_id=p.id
    JOIN reply r ON r.point_id=p.id AND l.reply_id=r.id
    JOIN task a ON a.topic_id=t.id AND l.task_id=a.id
    JOIN occurrence o ON o.task_id=a.id
    JOIN planned_day d ON d.occurrence_id=o.id
    JOIN task_resource attachment ON attachment.task_id=a.id
    JOIN resource image ON image.id=attachment.resource_id AND image.topic_id=t.id
    JOIN resource_blob blob ON blob.hash=image.hash
    WHERE l.kind='action' AND t.title=? AND m.title=? AND p.text=? AND r.text=?
      AND a.title=? AND d.day=? AND o.due_day=? AND o.status='todo'
      AND image.hash=? AND blob.length=? AND blob.bytes=?
  `,
    )
    .get(
      data.topic,
      data.renamed,
      data.point,
      data.reply,
      data.task,
      data.moved,
      data.deadline,
      data.hash,
      data.bytes,
      Buffer.from(data.image, "base64"),
    );
  assert(first && linked, "Stored meeting, reply, plan, deadline or PNG differs from generated input");
  const ids = [first.id, ...Object.values(linked)];
  assert.equal(new Set(ids).size, ids.length, "Duplicate generated IDs");
  return ids;
}

/**
 * Open only an existing synthetic test file. Never let a missing fixture turn into a new database.
 * @param {string} path - Closed repository in the disposable folder.
 * @param {number} seed - Replayable synthetic input.
 * @returns {object} Digests and generated identities retained in memory only.
 */
export function inspectStorage(path, seed) {
  assert(statSync(path, { throwIfNoEntry: false })?.isFile(), "Missing local storage");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    const recordIds = checkRecords(db, fixture(seed));
    const { repository_id, history_id } = db
      .prepare("SELECT repository_id,history_id FROM repository")
      .get();
    assert(repository_id && history_id && repository_id !== history_id, "Invalid repository identity");
    return { repository_id, history_id, recordIds };
  } finally {
    db.close();
  }
}

/**
 * Verify the identity fork independently, preserving the original record links.
 * @param {object} original - Identity measurements before transferring the backup.
 * @param {object} restored - Measurements from the independently restored file.
 */
export function compareCopy(original, restored) {
  assert(
    original.repository_id !== restored.repository_id && original.history_id !== restored.history_id,
    "Inherited repository or history identity",
  );
  assert(
    JSON.stringify(original.recordIds) === JSON.stringify(restored.recordIds),
    "Linked records changed",
  );
}

/**
 * Check the small, closed envelope for unexpected modifications during preview or handoff.
 * @param {string} path - Generated local backup.
 * @returns {string} SHA-256 digest.
 */
export function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
