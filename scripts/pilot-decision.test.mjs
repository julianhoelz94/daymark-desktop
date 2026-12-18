/** @file Exercise the offline decision with fabricated evidence only. No app or network access. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { test } from "node:test";
import { audit, template } from "./pilot-decision.mjs";

const revision = randomBytes(20).toString("hex");

/**
 * Construct a synthetic signed-off report reference for one distinct check.
 * @param {string} job - Test-only path under a reserved domain.
 * @returns {object} Successful attestation pinned to this test revision.
 */
function proof(job) {
  return { revision, url: "https://reports.invalid/" + job, passed: true };
}

/**
 * Supply the intended state independently from the decision logic.
 * @returns {object} Values observed in a hypothetical passing offline run.
 */
function observed() {
  return {
    meetings: 2,
    actions: 1,
    links: 1,
    linkedMeeting: 2,
    planned: ["2032-01-05"],
    deadline: "2032-01-07",
    outbound: 0,
  };
}

/**
 * Populate every check in a generated template, keeping synthetic operating systems independent.
 * @returns {object} A passing test record with unsupported tabs explicitly marked.
 */
function evidence() {
  const report = template();
  for (const name of ["windows", "macos"]) {
    const row = report[name];
    Object.assign(row, {
      os: name === "windows" ? "win32" : "darwin",
      release: "Test 1",
      arch: "x64",
      cpu: "Test CPU",
      ramBytes: 2 ** 32,
      webview: "123.0",
      seed: randomInt(1, 2 ** 32),
      webviewBlocked: false,
      native: proof(name),
      releaseSmoke: proof(name + "/release"),
      manual: proof(name + "/manual"),
      observed: observed(),
    });
    for (const key of Object.keys(row.checks)) row.checks[key] = true;
    for (const key of ["coldStartup", "meetingCreation", "localSave"]) {
      row.timings[key] = { method: "Synthetic monotonic clock", samplesMs: [4, 1, 2, 5] };
    }
    row.timings.tabActivation = { unavailable: "No tabs in this build" };
  }
  for (const direction of ["windowsToMac", "macToWindows"]) {
    const row = report[direction];
    row.result = proof(direction);
    row.fromRevision = revision;
    row.toRevision = revision;
    row.seed = report[row.from].seed;
    row.observed = observed();
    for (const key of Object.keys(row.checks)) row.checks[key] = true;
  }
  return report;
}

test("complete matching evidence yields a synthetic pilot decision with measured timing summaries", () => {
  const result = audit(evidence(), revision);
  assert.equal(result.decision, "go");
  assert.equal(result.windows.decision, "go");
  assert.equal(result.macos.decision, "go");
  assert.deepEqual(result.windows.timings.localSave, {
    n: 4,
    median: 3,
    p95: 5,
    targetMs: 100,
    met: true,
  });
  assert.equal(result.macos.timings.tabActivation.unavailable, "No tabs in this build");
});

test("incomplete or unreadable evidence cannot promote a candidate", () => {
  for (const input of [null, {}, template()]) {
    assert.equal(audit(input, revision).decision, "hold");
  }
  const result = spawnSync(process.execPath, ["scripts/pilot-decision.mjs", revision, "missing.json"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).decision, "hold");
  assert(!result.stdout.includes("missing.json"));
});

const other = randomBytes(20).toString("hex");
for (const [name, damage] of [
  ["missing Mac result", (r) => delete r.macos],
  ["different Windows source", (r) => (r.windows.native.revision = other)],
  ["release on another commit", (r) => (r.macos.releaseSmoke.revision = other)],
  ["missing release check", (r) => delete r.windows.releaseSmoke],
  ["wrong OS", (r) => (r.windows.os = "darwin")],
  ["missing native link", (r) => (r.macos.native.url = null)],
  ["skipped native launch", (r) => (r.windows.native.passed = "skipped")],
  ["failed cross-platform restore", (r) => (r.windowsToMac.result.passed = false)],
  ["missing reverse handoff", (r) => delete r.macToWindows],
  ["transfer from the wrong revision", (r) => (r.macToWindows.result.revision = other)],
  ["different restore endpoint build", (r) => (r.windowsToMac.toRevision = other)],
  ["swapped source", (r) => (r.windowsToMac.from = "macos")],
  ["different seed", (r) => (r.windowsToMac.seed = 0)],
  ["lost saved draft", (r) => (r.windows.checks.savedDraftRecovered = false)],
  ["partial action", (r) => (r.macos.checks.noPartialAction = false)],
  ["unknown clipboard behavior", (r) => delete r.macos.checks.pasteText],
  ["unverified resource bytes", (r) => (r.macToWindows.checks.resourceBytes = false)],
  [
    "wrong outcome on both systems",
    (r) => {
      r.windows.observed.actions = 0;
      r.macos.observed.actions = 0;
    },
  ],
  ["same wrong day after restore", (r) => (r.macToWindows.observed.planned = ["2032-01-02"])],
  ["outbound request", (r) => (r.macos.observed.outbound = 1)],
  ["empty sample set", (r) => (r.windows.timings.localSave.samplesMs = [])],
  ["missing tab activation measurement or explanation", (r) => delete r.macos.timings.tabActivation],
  ["invalid duration", (r) => (r.windows.timings.meetingCreation.samplesMs = [-1])],
  ["missing hardware", (r) => delete r.windows.cpu],
  [
    "unresolved issue",
    (r) => (r.windows.blockers = [{ issue: 16, reproduction: "Terminate action insert" }]),
  ],
]) {
  test(name + " prevents a go decision", () => {
    const report = evidence();
    damage(report);
    assert.equal(audit(report, revision).decision, "hold");
  });
}

test("a blocking engine difference requires a matching comparison and a new decision", () => {
  const report = evidence();
  report.windows.webviewBlocked = true;
  const before = audit(report, revision);
  assert(before.windows.reasons.includes("electronComparison"));
  assert.equal(before.macos.decision, "go");
  report.windows.electronComparison = proof("comparison");
  const after = audit(report, revision);
  assert(!after.windows.reasons.includes("electronComparison"));
  assert.equal(after.windows.decision, "hold");
  assert.equal(after.decision, "hold");
});

test("reject bad revision selectors even if every report agrees", () => {
  assert.equal(audit(evidence(), "").decision, "hold");
  assert.equal(audit(evidence(), other).decision, "hold");
});
