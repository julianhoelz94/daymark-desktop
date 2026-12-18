/** @file Check compiler diagnostics and execute one passing and one deliberately broken example. */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { invoke, run } from "./run.mjs";

const required = {
  missing_docs: 3,
  "clippy::missing_docs_in_private_items": 5,
  "clippy::missing_errors_doc": 9,
  "clippy::allow_attributes_without_reason": 10,
};

/**
 * Use identical source locations in both cases so a warning in the wrong place fails the trial.
 * @param {boolean} valid - Whether to include the documentation and correct example result.
 * @returns {string} A synthetic Rust library with stable diagnostics.
 */
function source(valid) {
  return [
    "//! Documentation trial.",
    valid ? "/// Exercise the private helper." : "",
    "pub fn exercise() { internal(); }",
    valid ? "/// Run the local check." : "",
    "fn internal() {}",
    "/// Read a fixed error.",
    valid ? "/// # Errors" : "",
    valid ? "/// Always returns an empty input error." : "",
    'pub fn read() -> Result<(), &\'static str> { Err("empty") }',
    valid ? '#[allow(dead_code, reason = "exercise a documented exception")]' : "#[allow(dead_code)]",
    "/// Reserve a helper for the suppression trial.",
    "fn unused() {}",
    "/// Double the supplied number.",
    "/// ```",
    `/// assert_eq!(api::twice(2), ${valid ? 4 : 5});`,
    "/// ```",
    "pub fn twice(x: i32) -> i32 { x * 2 }",
  ].join("\n");
}

/**
 * Require the exact lint names and line numbers so an unrelated failure cannot satisfy a test.
 * @param {string} root - Generated crate directory.
 * @param {boolean} valid - Whether this crate should compile without errors.
 */
function lint(root, valid) {
  const args = [
    "--edition=2024",
    "--crate-type=lib",
    "--emit=metadata",
    "--error-format=json",
    ...Object.keys(required).map((rule) => "-D" + rule),
    "api.rs",
  ];
  const { status, stderr } = invoke(root, "clippy-driver", args);
  assert.equal(status, valid ? 0 : 1, stderr);
  const errors = stderr
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((item) => item.level === "error" && item.spans.length)
    .map((item) => [item.code?.code, item.spans.find((span) => span.is_primary)?.line_start]);
  for (const [rule, line] of errors) console.log(`api.rs:${line} ${rule} 1 violation (limit 0)`);
  assert.deepEqual(errors.sort(), valid ? [] : Object.entries(required).sort(), stderr);
}

/**
 * Compile the library and execute the example. Reject a compiler or linker failure as evidence.
 * @param {string} root - Generated crate directory.
 * @param {boolean} valid - Whether the example should return the right number.
 */
function example(root, valid) {
  run(root, "rustc", ["--edition=2024", "--crate-type=lib", "api.rs"]);
  const result = invoke(root, "rustdoc", [
    "--edition=2024",
    "--test",
    "--extern",
    "api=libapi.rlib",
    "api.rs",
  ]);
  assert.equal(result.status, valid ? 0 : 101, result.stdout + result.stderr);
  if (valid) assert.match(result.stdout, /1 passed; 0 failed/);
  else {
    assert.match(result.stdout, /api\.rs - twice \(line 14\) \.\.\. FAILED/);
    assert.match(result.stdout, /left: 4\s+right: 5/);
    console.log("api.rs:14 doctest 1 failure (limit 0), expected 5, got 4");
  }
}

/**
 * Verify each documentation diagnostic against both versions of the same crate.
 * @param {string} root - Temporary workspace for both probes.
 */
export function checkDocs(root) {
  for (const valid of [false, true]) {
    writeFileSync(join(root, "api.rs"), source(valid));
    lint(root, valid);
    example(root, valid);
  }
  console.log("api.rs corrected sample: 0 lint errors, 1 doctest passed.");
}
