/** @file Independently read a completed Daymark export using only Node libraries. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Parse the all-quoted CSV dialect without splitting multiline titles.
 * @param {string} source - UTF-8 CSV.
 * @returns {string[][]} All fields including headings.
 */
export function rows(source) {
  const field = /"((?:""|[^"])*)"(,|\r\n)/gy;
  const output = [];
  let row = [];
  while (field.lastIndex < source.length) {
    const match = field.exec(source);
    assert(match);
    const value = match[1].replaceAll('""', '"');
    assert(!/^[\s\u0000-\u001f]*[=+@-]/u.test(value));
    row.push(value);
    if (match[2] !== ",") {
      output.push(row);
      row = [];
    }
  }
  assert.equal(row.length, 0);
  return output;
}

/** Reject absolute paths, traversal, links and extra files.
 * @param {string} folder - Chosen root.
 * @param {string} prefix - Current relative directory.
 * @returns {string[]} Plain payload names.
 */
function files(folder, prefix = "") {
  return readdirSync(join(folder, prefix)).flatMap((name) => {
    assert(!/[\\:]/.test(name));
    const path = prefix + name;
    const info = lstatSync(join(folder, path));
    if (info.isDirectory()) return files(folder, path + "/");
    assert(info.isFile());
    return [path];
  });
}

/** Check manifest coverage, hashes and identities in independent representations.
 * @param {string} folder - Export directory.
 * @returns {object} Verified counts.
 */
export function verify(folder) {
  const names = files(folder).sort();
  assert(names.includes("manifest.json"));
  /** Read a listed path. @param {string} name - Relative filename. @returns {Buffer} Original bytes. */
  const load = (name) => readFileSync(join(folder, name));
  const manifest = JSON.parse(load("manifest.json"));
  assert.equal(manifest.format, 1);
  assert.deepEqual(names, ["manifest.json", ...manifest.files.map((f) => f.path)].sort());
  for (const file of manifest.files) {
    const data = load(file.path);
    assert.equal(data.length, file.bytes);
    assert.equal(createHash("sha256").update(data).digest("hex"), file.sha256);
  }
  const data = JSON.parse(load("records.json"));
  assert.equal(data.revision, manifest.revision);
  for (const key of ["scope", "omitted", "external"]) assert.deepEqual(data[key], manifest[key]);
  const ids = new Set();
  for (const group of ["meetings", "tasks", "resources", "occurrences", "points", "replies"]) {
    for (const row of data[group]) {
      assert(row.id && !ids.has(row.id));
      ids.add(row.id);
    }
  }
  for (const link of data.links) {
    for (const id of [link.taskId, link.meetingId]) assert(ids.has(id) || data.external.includes(id));
  }
  const tasks = rows(load("tasks.csv").toString()).slice(1);
  assert.deepEqual(
    tasks.map((r) => r[0]),
    data.occurrences.map((o) => o.id),
  );
  assert.deepEqual(
    tasks.map((r) => r[1]),
    data.occurrences.map((o) => o.taskId),
  );
  assert.deepEqual(
    tasks.map((r) => r[4]),
    data.occurrences.map((o) => o.planned.join(" ")),
  );
  assert.deepEqual(
    tasks.map((r) => r[5]),
    data.occurrences.map((o) => o.due ?? ""),
  );
  assert.deepEqual(
    rows(load("hours.csv").toString()).slice(1),
    Object.entries(data.hours)
      .sort()
      .map(([d, m]) => [d, String(m), Math.floor(m / 60) + ":" + String(m % 60).padStart(2, "0")]),
  );
  assert.deepEqual(
    tasks.map((r) => r[3]),
    data.occurrences.map((o) => o.status),
  );
  const index = load("index.md").toString();
  for (const record of [...data.meetings, ...data.tasks, ...data.resources]) {
    assert(names.includes(record.path));
    assert(index.includes("](" + record.path + ")"));
  }
  for (const r of data.resources)
    assert.equal(createHash("sha256").update(load(r.path)).digest("hex"), r.hash);
  return {
    revision: data.revision,
    meetings: data.meetings.length,
    tasks: data.tasks.length,
    resources: data.resources.length,
    hours: Object.keys(data.hours).length,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(verify(process.argv[2])));
