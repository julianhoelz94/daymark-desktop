/** @file Measure first use and two reopens on disposable GitHub-hosted desktop runners. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const windows = platform() === "win32";

/**
 * Query the built-in Windows process manager without running a user profile.
 * @param {string} command - Internal expression yielding a single number.
 * @returns {number} Value printed by PowerShell.
 */
function queryWindows(command) {
  return Number(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command]));
}

/**
 * Sample the main process only. WebView helper processes have separate working sets.
 * @param {number} pid - Child PID assigned by the operating system.
 * @returns {number} Resident memory in bytes.
 */
function rootRss(pid) {
  const bytes = windows
    ? queryWindows(`(Get-Process -Id ${pid}).WorkingSet64`)
    : Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)])) * 1024;
  assert(bytes > 0, "Could not measure idle resident memory");
  return bytes;
}

/**
 * Fail if a second copy survives shutdown on the dedicated runner.
 * @returns {number} Count of Daymark processes, excluding separate system WebView helpers.
 */
function remainingProcesses() {
  if (windows)
    return queryWindows("@(Get-Process -Name daymark-desktop -ErrorAction SilentlyContinue).Count");
  return execFileSync("ps", ["-ax", "-o", "comm="], { encoding: "utf8" })
    .split("\n")
    .filter((name) => basename(name.trim()) === "daymark-desktop").length;
}

/**
 * Await the test-only driver's picker signal, sample idle memory and request normal shutdown.
 * @param {import("node:child_process").ChildProcessWithoutNullStreams} child - Newly spawned process with pipes.
 * @param {number} started - Monotonic timestamp immediately before spawn.
 * @param {number} idleMs - Delay between readiness and sampling.
 * @param {number} timeoutMs - Deadline for the entire launch, including shutdown.
 * @returns {Promise<object>} Reported engine version, elapsed milliseconds and main process RSS.
 * @throws If the child exits early, sends a malformed marker, hangs or fails to exit cleanly.
 */
export async function observe(child, started, idleMs = 2000, timeoutMs = 45000) {
  const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const stdout = createInterface({ input: child.stdout });
  const exit = once(child, "exit");
  const pipeError = once(child.stdin, "error");
  try {
    const [line] = await Promise.race([once(stdout, "line"), exit]);
    const readyMs = Math.round(performance.now() - started);
    assert.equal(typeof line, "string", "Exited or timed out before readiness");
    const marker = /^DAYMARK_READY ([\w.-]+(?: (?:dev|beta|canary))?)$/.exec(line);
    assert(marker, "Expected picker readiness and WebView version");
    await sleep(idleMs);
    const rootRssBytes = rootRss(child.pid);
    child.stdin.end("QUIT\n");
    const [code] = await Promise.race([exit, pipeError]);
    assert.equal(code, 0, "Failed or timed out during shutdown");
    return { webview: marker[1], readyMs, rootRssBytes };
  } finally {
    clearTimeout(timeout);
    stdout.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

/**
 * Reuse one clean directory across launches, checking for repository files after each exit.
 * @param {string} binary - Absolute path to a dedicated smoke build.
 * @param {string} profile - Temporary directory used only by this test run.
 */
async function measure(binary, profile) {
  const env = { ...process.env, DAYMARK_SMOKE_PROFILE: profile, WEBVIEW2_USER_DATA_FOLDER: profile };
  for (const run of ["fresh", "reopen-1", "reopen-2"]) {
    const started = performance.now();
    const child = spawn(binary, [], { cwd: profile, env: { ...env, DAYMARK_SMOKE_RUN: run } });
    child.stderr.resume();
    const sample = await observe(child, started);
    assert.equal(remainingProcesses(), 0, "Daymark process survived shutdown");
    const files = readdirSync(profile, { recursive: true });
    assert(!files.some((file) => /\.daymark$/i.test(file)), "Unexpected repository in smoke profile");
    console.log(JSON.stringify({ run, ...sample }));
  }
}

if (import.meta.main) {
  assert.equal(process.env.GITHUB_ACTIONS, "true", "Native launch requires isolated CI");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted", "Use a disposable hosted runner");
  assert(windows || platform() === "darwin", "Expected Windows or macOS");
  const binary = resolve(process.argv[2]);
  console.log(
    JSON.stringify({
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
  const profile = mkdtempSync(join(tmpdir(), "daymark-smoke-"));
  try {
    await measure(binary, profile);
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
