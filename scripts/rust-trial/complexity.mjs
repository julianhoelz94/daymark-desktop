/** @file Exercise the analyzer's cognitive field at both project limits and on Rust-specific syntax. */

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "./run.mjs";

const manifest = "tools/rust-quality/Cargo.toml";
const limits = { function: 15, file: 80 };
const syntax = `pub fn nested(flag: bool) { if flag { if flag {} } }
pub fn flat(flag: bool) { if flag {} if flag {} }
pub fn closure(flag: bool) { let _run = || if flag {}; }
pub async fn future(flag: bool) { let _future = async { if flag {} }; }
macro_rules! choose { ($flag:expr) => {if $flag {}}; }
pub fn indirect(flag: bool) { choose!(flag); }
`;

/**
 * Build the analyzer against the checked-in lockfile, retaining Cargo's actual output path.
 * @returns {string} Path to the current host executable.
 * @throws If Cargo fails to produce the probe.
 */
export function buildProbe() {
  const options = ["--locked", "--manifest-path", manifest];
  run(".", "cargo", ["fmt", "--manifest-path", manifest, "--check"]);
  run(".", "cargo", [
    "clippy",
    ...options,
    "--",
    "-Dwarnings",
    "-Dmissing-docs",
    "-Dclippy::missing-docs-in-private-items",
    "-Dclippy::missing-errors-doc",
    "-Dclippy::allow-attributes-without-reason",
  ]);
  const messages = run(".", "cargo", ["build", ...options, "--message-format=json"]);
  const report = messages
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
    .find((item) => item.executable && item.target.name === "daymark-complexity-probe");
  assert(report, "Cargo produced no analyzer");
  return report.executable;
}

/**
 * Generate independent decisions to exercise function and file limits separately.
 * @param {number[]} counts - Number of independent conditions per function.
 * @param {boolean} test - Whether to generate test functions.
 * @returns {string} Compilable Rust source.
 */
function generate(counts, test = false) {
  return counts
    .map((count, i) => {
      const prefix = test ? "#[test]\n" : "pub ";
      return `${prefix}fn case_${i}() {\n${"    if true {}\n".repeat(count)}}\n`;
    })
    .join("");
}

/**
 * Assert a real cognitive measurement and its threshold decision.
 * @param {string} path - Source location and item name.
 * @param {object} space - Analyzer report for the function or file.
 * @param {number} expected - Independently specified cognitive sum.
 * @param {number} limit - Inclusive complexity maximum.
 * @param {boolean} reject - Whether this specimen should cross the limit.
 */
function verify(path, space, expected, limit, reject) {
  const score = space.metrics.cognitive.sum;
  const message = `${path} cognitive ${score} (limit ${limit})`;
  console.log((score > limit ? "reject " : "pass ") + message);
  assert.equal(score, expected, message);
  assert.equal(score > limit, reject, message);
}

/**
 * Compile before analysis and verify that each expected function has a score.
 * @param {string} tool - Compiled probe executable.
 * @param {string} root - Generated source directory.
 * @param {string} file - Relative Rust path.
 * @param {object} specimen - Expected file and top-level function scores and failure kind.
 */
function examine(tool, root, file, specimen) {
  run(root, "rustc", ["--edition=2024", "--test", "--emit=metadata", file]);
  const unit = JSON.parse(run(root, tool, [file]));
  verify(file + ":1 file", unit, specimen.total, limits.file, specimen.fail === "file");
  assert.equal(unit.spaces.length, specimen.functions.length, file + " omitted or extra functions");
  unit.spaces.forEach((space, index) => {
    assert.equal(space.kind, "function");
    const location = `${file}:${space.start_line} ${space.name}`;
    verify(location, space, specimen.functions[index], limits.function, specimen.fail === "function");
    if (space.name === "closure") {
      assert.equal(space.spaces.length, 1);
      verify(location + " body", space.spaces[0], 2, limits.function, false);
    }
  });
}

/**
 * Require both tests and hand-written bindings in the inventory. Only generated output is excluded.
 * @param {string} root - Fresh directory for the fixtures.
 */
export function checkComplexity(root) {
  const tool = buildProbe();
  const probe = "tools/rust-quality/src/main.rs";
  const report = JSON.parse(run(".", tool, [probe]));
  verify(probe + ":1 file", report, 0, limits.file, false);
  assert.equal(report.spaces.length, 1);
  verify(
    probe + ":" + report.spaces[0].start_line + " main",
    report.spaces[0],
    0,
    limits.function,
    false,
  );
  const ten = Array(8).fill(10);
  const specimens = {
    "src/wrapper.rs": { functions: [15], total: 15 },
    "tests/boundary.rs": { functions: [16], total: 16, fail: "function" },
    "src/at_limit.rs": { functions: ten, total: 80 },
    "src/over_limit.rs": { functions: [11, ...ten.slice(1)], total: 81, fail: "file" },
    "src/syntax.rs": { functions: [3, 2, 2, 1, 0], total: 8, source: syntax },
  };
  mkdirSync(join(root, "target"));
  writeFileSync(join(root, "target/bindings.rs"), generate([16]));
  for (const [file, spec] of Object.entries(specimens)) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), spec.source ?? generate(spec.functions, file.startsWith("tests/")));
  }
  const sources = readdirSync(root, { recursive: true })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".rs") && !path.startsWith("target/"));
  assert.deepEqual(sources.sort(), Object.keys(specimens).sort());
  for (const file of sources) examine(tool, root, file, specimens[file]);
}
