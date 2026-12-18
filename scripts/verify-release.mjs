/** @file Independently inspect, launch and close a production-profile build on disposable runners. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  checkSockets,
  hosted,
  launch,
  powershell,
  query,
  windows,
} from "../tests/support/native-flow-process.js";

/**
 * Inspect the normal dependency tree and resulting binary independently.
 * @param {Buffer} executable - Native release image.
 * @param {string} graph - Cargo runtime packages and selected features.
 */
export function verifyBuild(executable, graph) {
  for (const marker of [
    "DAYMARK_READY",
    "DAYMARK_DONE",
    "DAYMARK_FAILED",
    "DAYMARK_SMOKE_",
    "daymarkRequests",
    "daymarkCase",
    "transfer.daymark-backup",
    "Die Fähre fährt über den Fluss.",
  ]) {
    assert(!executable.includes(marker), "Found a smoke hook in the release build");
  }
  assert(
    !/webdriver|tauri-driver|\bsmoke\b/i.test(graph),
    "Found an automation dependency in the normal build",
  );
}

/** Verify Cargo actually refuses to compile a release with a test-only feature. */
function rejectInstrumentation() {
  const result = spawnSync("cargo", ["build", "--release", "--features", "smoke", "--locked"], {
    cwd: "src-tauri",
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0, "Cargo accepted an instrumented release");
  assert(
    result.stderr?.includes("Daymark smoke instrumentation requires a debug build"),
    "Missing release guard or unrelated compiler failure",
  );
}

/**
 * Wait for a responsive native window then ask the OS for normal application shutdown.
 * @param {number} pid - Child PID assigned by the operating system.
 */
function closeWindow(pid) {
  if (windows) {
    powershell(`
      for ($attempt=0; $attempt -lt 100; $attempt++) {
        $app = Get-Process -Id ${pid}
        if ($app.MainWindowHandle -ne 0 -and $app.Responding -and $app.MainWindowTitle -eq "Daymark") {
          if (-not $app.CloseMainWindow()) { throw 'close failed' }
          exit 0
        }
        Start-Sleep -Milliseconds 200
      }
      throw 'window missing'
    `);
  } else {
    query("swift", [
      "-e",
      `
      import AppKit
      let pid: pid_t = ${pid}
      for _ in 0..<100 {
        let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String:Any]] ?? []
        let visible = list.contains { ($0[kCGWindowOwnerPID as String] as? Int32) == pid &&
                                      ($0[kCGWindowLayer as String] as? Int) == 0 }
        if visible, let app = NSRunningApplication(processIdentifier: pid), app.isFinishedLaunching {
          exit(app.terminate() ? 0 : 1)
        }
        Thread.sleep(forTimeInterval: 0.2)
      }
      exit(1)
    `,
    ]);
  }
}

/**
 * Launch independently of the smoke binary. A test marker or a repository on disk fails the check.
 * @param {string} binary - Absolute path to the release executable.
 * @param {string} profile - Fresh, synthetic profile.
 */
async function verifyWindow(binary, profile) {
  const child = launch(binary, profile, { run: "fresh" });
  const exit = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 90000);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output = (output + chunk).slice(-4096);
  });
  try {
    await Promise.race([sleep(3000), exit]);
    assert.equal(child.exitCode, null, "Production app exited before the window check");
    assert(!output.includes("DAYMARK_"), "Production app responded to the test protocol");
    checkSockets(child.pid);
    closeWindow(child.pid);
    const [code] = await exit;
    assert.equal(code, 0, "Release process did not close normally");
    assert(!output.includes("DAYMARK_"), "Unexpected production driver response");
    assert(
      !readdirSync(profile).some((name) => name.includes(".daymark")),
      "Release created a repository at startup",
    );
    console.log(
      "Production window opened and closed. No test handshake or sampled main-process sockets.",
    );
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

if (import.meta.main) {
  try {
    const binary = resolve(process.argv[2]);
    const graph = query("cargo", [
      "tree",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--locked",
      "-e",
      "normal",
      "-f",
      "{p} {f}",
    ]);
    const image = readFileSync(binary);
    verifyBuild(image, graph);
    // Tauri compresses embedded assets. Inspect the exact staging directory independently.
    for (const asset of readdirSync("dist/native")) {
      assert(!/\.(?:daymark|daymark-backup|sqlite|db)$/i.test(asset), "Found a packaged database");
      verifyBuild(readFileSync(resolve("dist/native", asset)), graph);
    }
    console.log("Native executable size in bytes", image.length);
    rejectInstrumentation();
    if (process.argv[3] === "--launch") await hosted(binary, verifyWindow);
    else {
      assert(!process.env.GITHUB_ACTIONS, "Hosted release checks must include --launch");
      console.log("Static release checks only. Native launch remains unverified.");
    }
  } catch (error) {
    console.error(
      error instanceof assert.AssertionError || error.message.startsWith("Runner operation")
        ? error.message.split("\n")[0]
        : "Release verification failed. Check native prerequisites.",
    );
    process.exitCode = 1;
  }
}
