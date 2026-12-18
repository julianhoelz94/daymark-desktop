/** @file Test the actual release feature guard and inspect the resulting native executable. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const executable = readFileSync(process.argv[2]);
for (const marker of ["DAYMARK_READY", "DAYMARK_SMOKE_PROFILE", "DAYMARK_FAILED", "DAYMARK_SMOKE_RUN"]) {
  assert(!executable.includes(marker), "Found a smoke hook in the release build");
}
console.log("Native executable size in bytes", executable.length);
const result = spawnSync("cargo", ["build", "--release", "--features", "smoke", "--locked"], {
  cwd: "src-tauri",
  encoding: "utf8",
});
assert.notEqual(result.status, 0, "Cargo accepted an instrumented release");
assert.match(result.stderr, /Daymark smoke instrumentation requires a debug build/);
