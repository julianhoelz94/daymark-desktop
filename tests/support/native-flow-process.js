/** @file Launch only on disposable hosted desktop runners and restrict the application process. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

/** Platform selection made by the hosted runner. */
export const windows = process.platform === "win32";

/**
 * Execute a fixed process-management operation, without forwarding operating system diagnostics.
 * @param {string} command - Internal executable name.
 * @param {string[]} args - Arguments generated locally.
 * @param {object} extra - Additional environment variables.
 * @returns {string} Captured output, for internal comparison only.
 */
export function query(command, args, extra = {}) {
  try {
    return execFileSync(command, args, {
      env: { ...process.env, ...extra },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60000,
    }).trim();
  } catch {
    throw Error("Runner operation failed: " + command);
  }
}

/**
 * Use Windows system tools directly, without running a user profile.
 * @param {string} script - Fixed PowerShell command.
 * @param {object} extra - Local binary path and temporary firewall rule identifier when needed.
 * @returns {string} Captured response.
 */
export function powershell(script, extra = {}) {
  return query(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; " + script],
    extra,
  );
}

/**
 * Restrict exactly the test executable. No system-wide network adapter changes are permitted.
 * @param {object} env - Unique rule identifier and absolute executable path.
 */
function restrictWindows(env) {
  powershell(
    `
    $profiles = Get-NetConnectionProfile | ForEach-Object {
      if ($_.NetworkCategory -eq 'DomainAuthenticated') { 'Domain' } else { $_.NetworkCategory.ToString() }
    }
    foreach ($category in $profiles) {
      if ((Get-NetFirewallProfile -PolicyStore ActiveStore -Name $category).Enabled -ne 'True') { throw 'inactive firewall' }
    }
    New-NetFirewallRule -Name $env:DAYMARK_RULE -DisplayName $env:DAYMARK_RULE -Direction Outbound -Program $env:DAYMARK_EXE -Action Block -Profile Any | Out-Null
    Get-NetFirewallRule -PolicyStore ActiveStore -Name $env:DAYMARK_RULE | Out-Null
  `,
    env,
  );
}

/**
 * Bind a new disposable profile and a process-scoped IP block to the requested CI run.
 * @param {string} binary - Absolute path to a built binary.
 * @param {Function} run - Executes the designated check with its isolated directory.
 */
export async function hosted(binary, run) {
  assert.equal(process.env.GITHUB_ACTIONS, "true", "Native launch requires isolated CI");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted", "Use a disposable hosted runner");
  assert(windows || process.platform === "darwin", "Expected Windows or macOS");
  const env = { DAYMARK_RULE: "Daymark-" + randomUUID(), DAYMARK_EXE: binary };
  const profile = mkdtempSync(join(tmpdir(), "daymark-smoke-"));
  try {
    if (windows) restrictWindows(env);
    await run(binary, profile);
  } finally {
    try {
      if (windows)
        powershell(
          "Get-NetFirewallRule -Name $env:DAYMARK_RULE -ErrorAction SilentlyContinue | Remove-NetFirewallRule",
          env,
        );
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
}

/**
 * Apply the macOS sandbox to the executable, using the existing Windows rule on Windows.
 * @param {string} binary - Absolute path to native app.
 * @param {string} profile - Private working directory containing only synthetic data.
 * @param {object} scenario - Driver input, intentionally ignored by release binaries.
 * @returns {import("node:child_process").ChildProcessWithoutNullStreams} Process with private pipes.
 */
export function launch(binary, profile, scenario) {
  const env = {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
    DAYMARK_SMOKE_PROFILE: profile,
    DAYMARK_SMOKE_CASE: JSON.stringify(scenario),
  };
  const policy = '(version 1) (allow default) (deny network-outbound (remote ip "*:*"))';
  const child = windows
    ? spawn(binary, [], { cwd: profile, env })
    : spawn("/usr/bin/sandbox-exec", ["-p", policy, binary], { cwd: profile, env });
  child.stderr.resume();
  return child;
}

/**
 * Snapshot IP sockets on the application process, excluding out-of-process WebView helpers.
 * @param {number} pid - Running main process.
 */
export function checkSockets(pid) {
  const lines = windows
    ? query("netstat.exe", ["-ano"]).split(/\r?\n/)
    : query("/usr/sbin/lsof", ["-nP", "-p", String(pid)]).split("\n");
  const used = windows
    ? lines.some(
        (line) => /^\s*(TCP|UDP)\s/.test(line) && line.trim().split(/\s+/).at(-1) === String(pid),
      )
    : lines.some((line) => /\bIPv[46]\b/.test(line));
  assert(!used, "Main process IP socket detected");
}
