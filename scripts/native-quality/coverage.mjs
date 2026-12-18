/** @file Compare instrumented Cargo tests to every source file in the native core. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../rust-trial/run.mjs";

const source = "native-core/src";
const minimum = 90;

/**
 * Collect only the test executables from this Cargo invocation, including cached artifacts.
 * @param {string} directory - Fresh directory for one set of raw LLVM profiles.
 * @returns {string[]} Test harness paths for the matching coverage map.
 * @throws If compilation or a test fails or Cargo omits all test executables.
 */
function testBinaries(directory) {
  const output = run(
    ".",
    "cargo",
    [
      "test",
      "--locked",
      "--manifest-path",
      "native-core/Cargo.toml",
      "--tests",
      "--message-format=json-render-diagnostics",
    ],
    {
      CARGO_TARGET_DIR: resolve("dist/coverage-target"),
      CARGO_ENCODED_RUSTFLAGS: "-C\u001finstrument-coverage",
      LLVM_PROFILE_FILE: join(directory, "%m-%p.profraw"),
    },
  );
  const binaries = [];
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("test result:")) console.log(line);
    if (!line.startsWith("{")) continue;
    const item = JSON.parse(line);
    if (item.reason === "compiler-artifact" && item.profile.test && item.executable)
      binaries.push(item.executable);
  }
  assert(binaries.length, "Cargo reported no native test executables");
  return binaries;
}

/**
 * Merge counters across unit and integration test processes using the compiler's own LLVM tools.
 * @param {string} directory - Profile directory for this invocation only.
 * @param {string[]} binaries - Executed Cargo test targets.
 * @returns {object[]} LLVM file summaries for the application sources.
 */
function summarize(directory, binaries) {
  const lib = run(".", "rustc", ["--print", "target-libdir"]).trim();
  const bin = join(lib, "..", "bin");
  const suffix = process.platform === "win32" ? ".exe" : "";
  const profile = join(directory, "tests.profdata");
  run(".", join(bin, "llvm-profdata" + suffix), ["merge", "-sparse", directory, "-o", profile]);
  const output = run(".", join(bin, "llvm-cov" + suffix), [
    "export",
    "--summary-only",
    "--instr-profile=" + profile,
    binaries[0],
    ...binaries.slice(1).map((binary) => "--object=" + binary),
    "--sources",
    resolve(source),
  ]);
  return JSON.parse(output).data[0].files;
}

/**
 * Display weighted coverage without rounding any count used for the decision.
 * @param {{count:number, covered:number}} value - Counters for one file or all files.
 * @returns {string} Measured fraction and percentage.
 */
function fraction({ count, covered }) {
  return `${covered}/${count} (${((100 * covered) / count).toFixed(2)}%)`;
}

/**
 * Reject missing files, duplicate or invalid counters and per-file scores below the minima.
 * @param {string[]} files - Expected executable source paths relative to the project root or absolute.
 * @param {object[]} report - LLVM summary records with filenames and line and function counters.
 * @throws If the report is incomplete or a file misses either threshold.
 */
export function verifyCoverage(files, report) {
  assert(files.length, "No native core sources found");
  const failures = [];
  const totals = { lines: { count: 0, covered: 0 }, functions: { count: 0, covered: 0 } };
  for (const file of files) {
    const matches = report.filter(({ filename }) => resolve(filename) === resolve(file));
    assert.equal(matches.length, 1, file + " expected one coverage report");
    for (const [metric, total] of Object.entries(totals)) {
      const value = matches[0].summary[metric];
      const label = `${file} ${metric}`;
      assert(Number.isSafeInteger(value?.count) && value.count > 0, label + " missing denominator");
      assert(
        Number.isSafeInteger(value.covered) && value.covered >= 0 && value.covered <= value.count,
        label + " invalid hit count",
      );
      const message = `${label} ${fraction(value)}, minimum ${minimum}%`;
      console.log(message);
      if (value.covered * 100 < value.count * minimum) failures.push(message);
      total.count += value.count;
      total.covered += value.covered;
    }
  }
  console.log(
    `Rust core total lines ${fraction(totals.lines)}, functions ${fraction(totals.functions)}`,
  );
  if (failures.length) throw Error(failures.join("\n"));
}

/**
 * Run all native-core unit and integration tests and discard their private raw profiles.
 * @throws If Cargo, the matching LLVM tools or any required measurement fails.
 */
export function checkCoverage() {
  const files = readdirSync(source, { recursive: true })
    .filter((name) => name.endsWith(".rs"))
    .map((name) => source + "/" + name.replaceAll("\\", "/"))
    .sort();
  mkdirSync("dist", { recursive: true });
  const directory = mkdtempSync(resolve("dist/native-profiles-"));
  try {
    const binaries = testBinaries(directory);
    verifyCoverage(files, summarize(directory, binaries));
  } finally {
    rmSync(directory, { recursive: true });
  }
}
