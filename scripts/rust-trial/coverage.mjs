/** @file Calibrate module coverage with and without a test referencing the recovery module. */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./run.mjs";

const extension = process.platform === "win32" ? ".exe" : "";
const modules = ["checked.rs", "recovery/mod.rs"];
const minimum = 90;

/**
 * Compile two modules with the only call to recovery entirely absent from the first test build.
 * @param {string} root - Fresh directory for generated input and output.
 * @param {boolean} all - Include the recovery test in the second build.
 * @returns {string} Absolute path to the executable test harness.
 */
function compile(root, all) {
  mkdirSync(join(root, "recovery"), { recursive: true });
  for (const file of modules) {
    writeFileSync(join(root, file), "pub fn count(ready: bool) -> u8 { if ready { 1 } else { 0 } }\n");
  }
  writeFileSync(
    join(root, "lib.rs"),
    `pub mod checked;
pub mod recovery;
#[test]
fn primary() {
    assert_eq!(checked::count(true), 1);
    assert_eq!(checked::count(false), 0);
}
#[cfg(with_recovery)]
#[test]
fn restore() {
    assert_eq!(recovery::count(true), 1);
    assert_eq!(recovery::count(false), 0);
}
`,
  );
  const binary = join(root, (all ? "both" : "primary") + extension);
  const flags = all ? ["--cfg", "with_recovery"] : [];
  run(root, "rustc", [
    "--edition=2024",
    "--test",
    ...flags,
    "lib.rs",
    "-C",
    "instrument-coverage",
    "-o",
    binary,
  ]);
  return binary;
}

/**
 * Keep each run isolated and decode its counters with tools matching the active compiler.
 * @param {string} root - Scratch directory where the binary was compiled.
 * @param {string} binary - Absolute path to the test harness.
 * @param {boolean} all - Include the recovery test alongside the primary one.
 * @returns {object[]} File summaries exported directly by llvm-cov.
 */
function measure(root, binary, all) {
  const lib = run(root, "rustc", ["--print", "target-libdir"]).trim();
  const tools = join(lib, "..", "bin");
  const profile = all ? "both" : "primary";
  const raw = profile + ".profraw";
  const data = profile + ".profdata";
  run(root, binary, [], { LLVM_PROFILE_FILE: raw });
  run(root, join(tools, "llvm-profdata" + extension), ["merge", "-sparse", raw, "-o", data]);
  const report = run(root, join(tools, "llvm-cov" + extension), [
    "export",
    "--summary-only",
    "--instr-profile=" + data,
    binary,
  ]);
  return JSON.parse(report).data[0].files;
}

/**
 * Check the single-line function's counters and the proposed decision for each metric.
 * @param {string} file - Relative path to the runtime module.
 * @param {object} summary - Raw counters for the file.
 * @param {boolean} exercised - Whether the selected tests should have reached this module.
 */
function verifyModule(file, summary, exercised) {
  assert.equal(summary.branches.count, 0, file + " branch data available, review the proposal");
  for (const metric of ["lines", "functions"]) {
    const { count, covered } = summary[metric];
    const rate = (100 * covered) / count;
    const result = rate >= minimum ? "pass" : "reject";
    const message = `${file}:1 ${metric} ${covered}/${count} (${rate}%), minimum ${minimum}%`;
    console.log(`${result} ${message}`);
    assert.equal(count, 1, message);
    assert.equal(covered, exercised ? 1 : 0, message);
    assert.equal(result, exercised ? "pass" : "reject", message);
  }
}

/**
 * Prove each runtime file contributes to both denominators, even when its directory is untested.
 * @param {string} root - Fresh absolute directory. Writes only synthetic Rust and coverage artifacts.
 * @throws {Error} If measured rates, inclusion or branch support differ from the calibration.
 */
export function checkCoverage(root) {
  for (const all of [false, true]) {
    const binary = compile(root, all);
    const files = measure(root, binary, all);
    for (const file of modules) {
      const matches = files.filter(({ filename }) =>
        filename.replaceAll("\\", "/").endsWith("/" + file),
      );
      assert.equal(matches.length, 1, file + " must appear exactly once in coverage");
      verifyModule(file, matches[0].summary, all || file === "checked.rs");
    }
  }
}
