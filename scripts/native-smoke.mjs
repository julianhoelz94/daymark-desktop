/** @file Measure native capture, restart, backup and restore on disposable hosted runners. */
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { statSync, writeFileSync } from "node:fs";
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
  const values = /^DAYMARK_DONE (\d+) (\d+) (\d+)$/.exec(line);
  assert(values, "Expected completed native operation");
  const [, meetingMs, actionMs, outbound] = values.map(Number);
  assert.equal(outbound, 0, "WebView outbound attempt");
  return { meetingMs, actionMs, outbound };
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
  const exit = once(child, "exit");
  const pipeError = once(child.stdin, "error");
  try {
    const [line] = await Promise.race([once(stdout, "line"), exit]);
    const readyMs = Math.round(performance.now() - started);
    assert.equal(typeof line, "string", "Exited or timed out before readiness");
    const marker = /^DAYMARK_READY (\d[\w.-]*(?: (?:dev|beta|canary))?)$/.exec(line);
    assert(marker, "Expected picker readiness and WebView version");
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
    return { webview: marker[1], readyMs, rootRssBytes, ...metrics };
  } finally {
    clearTimeout(timeout);
    stdout.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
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
  let original, hash;
  for (const run of ["fresh", "reopen", "restore", "zoom"]) {
    console.log("Starting " + run);
    const started = performance.now();
    const child = launch(binary, profile, { run, data });
    const sample = await observe(child, started, 2000, 90000, checkSockets);
    assert.equal(remainingProcesses(), 0, "Daymark process survived shutdown");
    const current = inspectStorage(primary, seed);
    original ??= current;
    hash ??= digest(backup);
    assert(JSON.stringify(original) === JSON.stringify(current), "Storage identity changed on reopen");
    assert(hash === digest(backup), "Backup changed during preview or restore");
    if (run === "restore")
      compareCopy(original, inspectStorage(join(profile, "restored.daymark"), seed));
    console.log(JSON.stringify({ run, ...sample, socketSamples: 2 }));
  }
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
