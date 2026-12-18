/** @file Measure native capture, restart, backup and restore on disposable hosted runners. */
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
  checkSockets,
  hosted,
  launch,
  powershell,
  query,
  windows,
} from "../tests/support/native-flow-process.js";
import { compareCopy, digest, fixture, inspectStorage } from "../tests/support/native-flow-storage.js";

/**
 * Sample the main process only. WebView helper processes have separate working sets.
 * @param {number} pid - Child PID assigned by the operating system.
 * @returns {number} Resident memory in bytes.
 */
function rootRss(pid) {
  const bytes = windows
    ? Number(powershell(`(Get-Process -Id ${pid}).WorkingSet64`))
    : Number(query("ps", ["-o", "rss=", "-p", String(pid)])) * 1024;
  assert(bytes > 0, "Could not measure idle resident memory");
  return bytes;
}

/**
 * Fail if a second copy survives shutdown on the dedicated runner.
 * @returns {number} Count of Daymark processes, excluding separate system WebView helpers.
 */
function remainingProcesses() {
  if (windows)
    return Number(
      powershell("@(Get-Process -Name daymark-desktop -ErrorAction SilentlyContinue).Count"),
    );
  return query("ps", ["-ax", "-o", "comm="])
    .split("\n")
    .filter((name) => basename(name.trim()) === "daymark-desktop").length;
}

/**
 * Validate a driver response without relaying arbitrary messages to public logs.
 * @param {unknown} line - Raw driver marker.
 * @returns {object} Verified UI save latencies and zero observed external resources.
 */
function result(line) {
  assert.equal(typeof line, "string", "Lost driver during native operation");
  const failure =
    /^DAYMARK_FAILED (picker|missing|create|meeting|paste|action|drag|undo|move|rename|backup|reopen|links|preview|copy|close)$/.exec(
      line,
    );
  if (failure) throw Error("Native assertion failed during " + failure[1]);
  const values = /^DAYMARK_DONE (\d+) (\d+) (\d+) (\d+)$/.exec(line);
  assert(values, "Expected completed native operation");
  const [, meetingMs, actionMs, moveMs, outbound] = values.map(Number);
  assert.equal(outbound, 0, "WebView outbound attempt");
  return { meetingMs, actionMs, moveMs, outbound };
}

/**
 * Accept only known startup stages and bounded WebKit or WebView2 version strings.
 * @param {unknown} line - Raw startup marker, never logged.
 * @returns {string} A validated engine version for the measurements.
 */
function readiness(line) {
  assert.equal(typeof line, "string", "Exited or timed out before readiness");
  const failure = /^DAYMARK_FAILED (startup|current|fonts|controls|focus|labels|bounds|engine)$/.exec(
    line,
  );
  if (failure) throw Error("Native assertion failed during " + failure[1]);
  const marker = /^DAYMARK_READY (\d[\w.+-]{0,62}(?: (?:dev|beta|canary))?)$/.exec(line);
  assert(marker, "Expected picker readiness and WebView version");
  return marker[1];
}

/**
 * Require readiness, completed native UI assertions and a normal process exit, in order.
 * @param {import("node:child_process").ChildProcessWithoutNullStreams} child - Process with pipes.
 * @param {number} started - Monotonic timestamp before spawn.
 * @param {number} idleMs - Delay between readiness and sampling.
 * @param {number} timeoutMs - Deadline for the entire launch, including shutdown.
 * @param {Function} inspect - Optional runner-specific process check, never needed by pipe tests.
 * @returns {Promise<object>} Engine, launch time, main process RSS and driver measurements.
 */
export async function observe(child, started, idleMs = 2000, timeoutMs = 90000, inspect = () => {}) {
  const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const stdout = createInterface({ input: child.stdout });
  // A fatal startup marker can still be in the pipe when the child exits.
  const exit = once(child, "close");
  const pipeError = once(child.stdin, "error");
  try {
    const [line] = await Promise.race([once(stdout, "line"), exit]);
    const readyMs = Math.round(performance.now() - started);
    const webview = readiness(line);
    await sleep(idleMs);
    const rootRssBytes = rootRss(child.pid);
    inspect(child.pid);
    const complete = once(stdout, "line");
    child.stdin.write("RUN\n");
    const [message] = await Promise.race([complete, exit, pipeError]);
    const metrics = result(message);
    inspect(child.pid);
    child.stdin.end("QUIT\n");
    const [code] = await Promise.race([exit, pipeError]);
    assert.equal(code, 0, "Failed or timed out during shutdown");
    return { webview, readyMs, rootRssBytes, ...metrics };
  } finally {
    clearTimeout(timeout);
    stdout.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

/**
 * Summarize actual foreground saves and launches. Exclude restarts and placeholder timings.
 * @param {object[]} fresh - One complete observation per fresh profile.
 * @returns {object} Median, nearest-rank p95 and original millisecond samples for the audit.
 */
export function baseline(fresh) {
  assert(fresh.length > 0, "Missing timing samples");
  const report = {};
  for (const field of ["readyMs", "meetingMs", "actionMs", "moveMs"]) {
    const samplesMs = fresh.map((row) => row[field]);
    assert(
      samplesMs.every((t) => Number.isSafeInteger(t) && t > 0),
      "Missing " + field,
    );
    const sorted = samplesMs.toSorted((a, b) => a - b);
    const n = sorted.length;
    const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
    report[field] = { n, median, p95: sorted[Math.ceil(n * 0.95) - 1], samplesMs };
  }
  return report;
}

/**
 * Require a complete debug run, including process exit and local network observations.
 * @param {string} binary - Debug executable path on this runner.
 * @param {string} profile - Private temporary directory.
 * @param {object} scenario - A phase and the generated records for that phase.
 * @returns {Promise<object>} Sanitized measurements for this run.
 */
async function phase(binary, profile, scenario) {
  console.log("Starting " + scenario.run);
  const started = performance.now();
  const child = launch(binary, profile, scenario);
  const sample = await observe(child, started, 2000, 90000, checkSockets);
  assert.equal(remainingProcesses(), 0, "Daymark process survived shutdown");
  console.log(JSON.stringify({ run: scenario.run, ...sample, socketSamples: 2 }));
  return sample;
}

/**
 * Create a clean profile once, retaining the file only for restart and restore checks.
 * @param {string} binary - Absolute path to a dedicated smoke build.
 * @param {string} profile - Temporary directory used only by this test run.
 */
async function measure(binary, profile) {
  const seed = process.env.DAYMARK_SEED ? Number(process.env.DAYMARK_SEED) : randomInt(1, 0x100000000);
  const data = fixture(seed);
  console.log(
    JSON.stringify({
      seed,
      build: process.env.GITHUB_SHA,
      smokeBytes: statSync(binary).size,
      os: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0].model,
      logicalCpus: cpus().length,
      ramBytes: totalmem(),
    }),
  );
  const primary = join(profile, "primary.daymark");
  const backup = join(profile, "transfer.daymark-backup");
  const fresh = [];
  const count = Number(process.env.DAYMARK_SAMPLES || 5);
  assert(Number.isInteger(count) && count >= 1 && count <= 30, "Expected 1 to 30 fresh runs");
  let original, hash;
  for (const run of ["fresh", "reopen", "restore", "zoom"]) {
    const sample = await phase(binary, profile, { run, data });
    if (run === "fresh") fresh.push(sample);
    const current = inspectStorage(primary, seed);
    original ??= current;
    hash ??= digest(backup);
    assert(JSON.stringify(original) === JSON.stringify(current), "Storage identity changed on reopen");
    assert(hash === digest(backup), "Backup changed during preview or restore");
    if (run === "restore")
      compareCopy(original, inspectStorage(join(profile, "restored.daymark"), seed));
  }
  while (fresh.length < count) {
    const isolated = mkdtempSync(join(profile, "timing-"));
    const sample = await phase(binary, isolated, { run: "fresh", data });
    assert.equal(sample.webview, fresh[0].webview, "Engine changed between samples");
    inspectStorage(join(isolated, "primary.daymark"), seed);
    digest(join(isolated, "transfer.daymark-backup"));
    fresh.push(sample);
  }
  console.log(JSON.stringify({ freshDebug: baseline(fresh) }));
}

/**
 * Compare locally generated closed files on offline media without moving or modifying them.
 * @param {string} folder - Disposable folder containing the two test repositories.
 * @param {number} seed - Seed used for manual capture.
 */
function handoff(folder, seed) {
  const original = inspectStorage(join(folder, "primary.daymark"), seed);
  compareCopy(original, inspectStorage(join(folder, "restored.daymark"), seed));
  console.log(
    "Verified generated meeting IDs, plan, deadline, reply, PNG bytes, SHA-256 and independent repository identities.",
  );
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "--handoff") handoff(process.argv[3], Number(process.argv[4]));
    else if (process.argv[2] === "--fixture") {
      const { image, ...data } = fixture(Number(process.argv[3]));
      writeFileSync(join(process.argv[4], "sample.png"), Buffer.from(image, "base64"), { flag: "wx" });
      console.log(JSON.stringify(data, null, 2));
    } else await hosted(resolve(process.argv[2]), measure);
  } catch (error) {
    console.error(
      error instanceof assert.AssertionError ||
        /^(Native assertion|Runner operation)/.test(error.message)
        ? error.message.split("\n")[0]
        : "Native process or storage failure. Check runner prerequisites.",
    );
    process.exitCode = 1;
  }
}
