/** @file Audit a reviewed, synthetic offline trial. No network access or automatic shell change. */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

// This oracle comes from the planned scenario, never from either device's snapshot.
const expected = {
  meetings: 2,
  actions: 1,
  links: 1,
  linkedMeeting: 2,
  planned: ["2032-01-05"],
  deadline: "2032-01-07",
  outbound: 0,
};
const editorChecks = [
  "cleanOffline",
  "noAccount",
  "networkTrace",
  "realStorage",
  "typing",
  "composition",
  "wrappedReply",
  "keyboardOnly",
  "focusOrder",
  "pasteText",
  "pasteImage",
  "zoom",
  "crossWeek",
  "dragTarget",
  "undo",
  "reopen",
  "bothDirections",
  "interruptedWrite",
  "savedDraftRecovered",
  "noPartialAction",
];
const restoreChecks = [
  "freshProfile",
  "noAccount",
  "networkTrace",
  "readOnlyPreview",
  "verifiedCopy",
  "newIdentities",
  "replyText",
  "recordIds",
  "bothDirections",
  "resourceBytes",
  "reopenedDisconnected",
];
const targets = { coldStartup: 2000, meetingCreation: 1000, localSave: 100, tabActivation: 100 };

/**
 * Start with unanswered fields. Even a negative assertion like zero network attempts needs evidence.
 * @param {string[]} keys - Required observations.
 * @returns {object} A distinct blank record.
 */
function blank(keys) {
  return Object.fromEntries(keys.map((key) => [key, null]));
}

/**
 * Reserve a link to one reviewed job or walkthrough at a specific commit.
 * @returns {object} Unverified evidence.
 */
function reference() {
  return blank(["revision", "url", "passed"]);
}

/**
 * Collect each installed WebView's evidence independently.
 * @returns {object} Blank native, release and manual results with raw timing series in milliseconds.
 */
function machine() {
  return {
    ...blank(["os", "release", "arch", "cpu", "ramBytes", "webview", "seed"]),
    native: reference(),
    releaseSmoke: reference(),
    manual: reference(),
    checks: blank(editorChecks),
    observed: blank(Object.keys(expected)),
    timings: Object.fromEntries(
      Object.keys(targets).map((key) => [key, { method: null, samplesMs: [] }]),
    ),
    webviewBlocked: null,
    electronComparison: null,
    blockers: [],
  };
}

/**
 * Pair source and destination for a disconnected restore.
 * @param {string} from - Source operating system.
 * @param {string} to - Receiving operating system.
 * @returns {object} Blank handoff report.
 */
function transfer(from, to) {
  return {
    from,
    to,
    fromRevision: null,
    toRevision: null,
    seed: null,
    result: reference(),
    checks: blank(restoreChecks),
    observed: blank(Object.keys(expected)),
    blockers: [],
  };
}

/**
 * Generate an empty evidence file. The expected commit comes independently from the caller.
 * @returns {object} Four separate evidence records. All start on hold.
 */
export function template() {
  return {
    windows: machine(),
    macos: machine(),
    windowsToMac: transfer("windows", "macos"),
    macToWindows: transfer("macos", "windows"),
  };
}

/**
 * Require a recorded description or environment detail.
 * @param {unknown} value - User-supplied field.
 * @returns {boolean} Whether the field contains text.
 */
function text(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Check references without fetching or printing private links. Reviewers verify their contents.
 * @param {object} proof - A report link with a build SHA and explicit outcome.
 * @param {string} revision - Independently selected full Git revision.
 * @returns {boolean} True for an affirmative result from the chosen revision.
 */
function verified(proof, revision) {
  if (proof?.passed !== true || proof.revision !== revision) return false;
  if (!text(proof.url) || !URL.canParse(proof.url)) return false;
  const url = new URL(proof.url);
  return url.protocol === "https:" && !url.username && !url.password && url.pathname !== "/";
}

/**
 * Compute the median and nearest-rank p95 from measured milliseconds.
 * @param {object} input - One method and its raw samples. Only tab activation can be unavailable.
 * @param {string} metric - Name from the performance targets.
 * @returns {object|null} A summary or null for missing or invalid observations.
 */
function timing(input, metric) {
  if (metric === "tabActivation" && text(input?.unavailable) && !Object.hasOwn(input, "samplesMs")) {
    return { unavailable: input.unavailable };
  }
  const raw = input?.samplesMs;
  if (!text(input?.method) || !Array.isArray(raw) || !raw.length) return null;
  if (!raw.every((value) => Number.isFinite(value) && value >= 0)) return null;
  const sorted = raw.toSorted((a, b) => a - b);
  const n = sorted.length;
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  const p95 = sorted[Math.ceil(n * 0.95) - 1];
  const targetMs = targets[metric];
  return { n, median, p95, targetMs, met: p95 < targetMs };
}

/**
 * Require issue numbers and reproducible steps for outstanding failures.
 * @param {object} entry - One unresolved finding.
 * @returns {boolean} Whether the corrective issue is actionable.
 */
function actionable(entry) {
  return Number.isSafeInteger(entry?.issue) && entry.issue > 0 && text(entry.reproduction);
}

/**
 * Compare against the scenario and require explicit answers, including a blocker inventory.
 * @param {object} row - A local trial or directed handoff.
 * @param {string[]} checks - Mandatory reviewed assertions for this leg.
 * @returns {string[]} Missing checks or discrepancies, without echoing any user data.
 */
function findings(row, checks) {
  const reasons = checks.filter((key) => row.checks?.[key] !== true);
  if (!isDeepStrictEqual(row.observed, expected)) reasons.push("observed");
  if (!Array.isArray(row.blockers)) reasons.push("blockerInventory");
  else if (row.blockers.length) {
    reasons.push("openIssues");
    if (!row.blockers.every(actionable)) reasons.push("issueAndReproduction");
  }
  return reasons;
}

/**
 * Validate the operating system, machine and replay seed recorded by the native job.
 * @param {object} row - Job metadata and reviewer observations.
 * @param {string} os - Required Node platform identifier.
 * @returns {string[]} Missing fields or invalid machine details.
 */
function environment(row, os) {
  const reasons = ["release", "arch", "cpu", "webview"].filter((key) => !text(row[key]));
  if (row.os !== os) reasons.push("os");
  if (!Number.isSafeInteger(row.ramBytes) || row.ramBytes <= 0) reasons.push("ramBytes");
  if (!Number.isInteger(row.seed) || row.seed <= 0 || row.seed > 0xffffffff) reasons.push("seed");
  return reasons;
}

/**
 * Determine whether a local WebView demonstrated the entire workflow.
 * @param {object} row - One machine's reports, environment and measurements.
 * @param {string} os - Required Node platform identifier.
 * @param {string} revision - Exact commit under review.
 * @returns {object} Local findings and timing summaries before transfer checks.
 */
function local(row, os, revision) {
  const reasons = findings(row, editorChecks).concat(environment(row, os));
  for (const key of ["native", "releaseSmoke", "manual"]) {
    if (!verified(row[key], revision)) reasons.push(key);
  }
  if (row.webviewBlocked !== false) reasons.push("webviewAssessment");
  if (row.webviewBlocked === true && !verified(row.electronComparison, revision))
    reasons.push("electronComparison");
  const timings = {};
  for (const key of Object.keys(targets)) {
    timings[key] = timing(row.timings?.[key], key);
    if (!timings[key]) reasons.push(key);
  }
  return { reasons, timings };
}

/**
 * Both systems participate in each restore. Either failure blocks the shared workflow.
 * @param {object} row - Observations from a single direction.
 * @param {string} from - Required sender.
 * @param {string} to - Required receiver.
 * @param {number} seed - Source scenario identifier.
 * @param {string} revision - Required commit for both endpoints.
 * @returns {string[]} Missing evidence for this direction.
 */
function handoff(row, from, to, seed, revision) {
  const reasons = findings(row, restoreChecks);
  if (row.from !== from || row.to !== to) reasons.push("direction");
  if (row.fromRevision !== revision || row.toRevision !== revision) reasons.push("revision");
  if (!Number.isInteger(seed) || row.seed !== seed) reasons.push("seed");
  if (!verified(row.result, revision)) reasons.push("result");
  return reasons;
}

/**
 * Give both systems a decision, keeping shared limitations visible.
 * @param {object} report - A completed template.
 * @param {string} revision - Trusted revision chosen separately from the evidence file.
 * @returns {object} Per-platform findings, transfer checks and the combined Tauri decision.
 */
export function audit(report, revision) {
  const windows = local(report?.windows ?? {}, "win32", revision);
  const macos = local(report?.macos ?? {}, "darwin", revision);
  const windowsToMac = handoff(
    report?.windowsToMac ?? {},
    "windows",
    "macos",
    report?.windows?.seed,
    revision,
  );
  const macToWindows = handoff(
    report?.macToWindows ?? {},
    "macos",
    "windows",
    report?.macos?.seed,
    revision,
  );
  for (const row of [windows, macos]) {
    if (!/^[a-f0-9]{40}$/.test(revision)) row.reasons.push("revision");
    if (windowsToMac.length) row.reasons.push("windowsToMac");
    if (macToWindows.length) row.reasons.push("macToWindows");
    row.decision = row.reasons.length ? "hold" : "go";
  }
  const decision = windows.decision === "go" && macos.decision === "go" ? "go" : "hold";
  return { decision, windows, macos, windowsToMac, macToWindows };
}

if (import.meta.main) {
  try {
    const [, , revision, path] = process.argv;
    if (revision === "--template") console.log(JSON.stringify(template(), null, 2));
    else {
      const result = audit(JSON.parse(readFileSync(path, "utf8")), revision);
      console.log(JSON.stringify(result, null, 2));
      if (result.decision !== "go") process.exitCode = 1;
    }
  } catch {
    console.log(JSON.stringify({ decision: "hold", reason: "unreadable_evidence" }));
    process.exitCode = 1;
  }
}
