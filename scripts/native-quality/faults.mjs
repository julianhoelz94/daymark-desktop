/** @file Exercise the real checkers on disposable files with one deliberate defect at a time. */

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { invoke, run } from "../rust-trial/run.mjs";
import { checkFile } from "./dependencies.mjs";
import { readability } from "./readability.mjs";

/**
 * Require both nonzero exit and the expected diagnostic. A tool crash cannot pass.
 * @param {string} root - Temporary repository directory.
 * @param {string} command - Tool executable.
 * @param {string[]} args - Raw tool arguments.
 * @param {RegExp} diagnostic - Signature of the intended failure.
 */
function reject(root, command, args, diagnostic) {
  const { status, stdout, stderr } = invoke(root, command, args);
  assert.notEqual(status, 0, "Expected rejection for " + diagnostic);
  assert.match(stdout + stderr, diagnostic);
}

/**
 * Check one formatting violation, missing documentation and both cognitive boundaries.
 * @param {string} root - Disposable directory.
 * @param {string} probe - Compiled analyzer path.
 */
function rustFaults(root, probe) {
  const file = join(root, "bad.rs");
  writeFileSync(file, "//! Fixture.\npub fn read( ){ }\n");
  reject(root, "rustfmt", ["--edition", "2024", "--check", file], /Diff in .*bad\.rs/);
  writeFileSync(file, "//! Fixture.\npub fn read() {}\n");
  reject(
    root,
    "clippy-driver",
    ["--crate-type=lib", "--emit=metadata", "-Dmissing-docs", file],
    /missing documentation for a function/,
  );
  writeFileSync(file, "fn read() {" + "if true {}".repeat(16) + "}");
  assert.throws(() => readability(probe, [file]), /function cognitive 16 \(limit 15\)/);
  writeFileSync(
    file,
    Array.from({ length: 9 }, (_, i) => `fn f${i}() {${"if true {}".repeat(9)}}\n`).join(""),
  );
  assert.throws(() => readability(probe, [file]), /file cognitive 81 \(limit 80\)/);
}

/**
 * Keep the same linked function in both builds. Only the test calling it changes.
 * @param {string} root - Repository containing an otherwise empty Cargo package.
 */
function missingTest(root) {
  const crate = join(root, "native-core");
  mkdirSync(join(crate, "src"), { recursive: true });
  writeFileSync(
    join(crate, "Cargo.toml"),
    '[package]\nname = "probe"\nversion = "0.1.0"\nedition = "2024"\n',
  );
  writeFileSync(join(crate, "src/lib.rs"), "pub fn value() -> u8 { 1 }\n");
  run(crate, "cargo", ["generate-lockfile", "--offline"]);
  const script = new URL("./coverage.mjs", import.meta.url).href;
  const args = [
    "--input-type=module",
    "-e",
    `import {checkCoverage} from ${JSON.stringify(script)}; checkCoverage();`,
  ];
  reject(root, process.execPath, args, /lib\.rs lines 0\/1 .*minimum 90%/);
  mkdirSync(join(crate, "tests"));
  writeFileSync(
    join(crate, "tests/check.rs"),
    "#[test]\nfn check() { assert_eq!(probe::value(), 1); }\n",
  );
  assert.match(run(root, process.execPath, args), /lib\.rs functions 1\/1 /);
}

/**
 * Require the native operation and Markdown checkers to reject stale and broken files.
 * @param {string} root - Temporary checkout, separate from maintained source.
 */
function staleFiles(root) {
  mkdirSync(join(root, "native-ui"));
  copyFileSync("native-core/operations.json", join(root, "native-core/operations.json"));
  const file = join(root, "native-ui/operations.ts");
  copyFileSync("native-ui/operations.ts", file);
  const operation = [resolve("scripts/operations.mjs"), "--check"];
  run(root, process.execPath, operation);
  writeFileSync(file, "export const operations = [];\n");
  reject(root, process.execPath, operation, /Regenerate with node scripts\/operations\.mjs/);
  mkdirSync(join(root, "docs/user"), { recursive: true });
  for (const name of ["README.md", "AGENTS.md", "CONTRIBUTING.md"]) writeFileSync(join(root, name), "");
  writeFileSync(
    join(root, "docs/user/guide.md"),
    "# Example\n\nRead a guide.\n\n## Steps\n\n1. Read [guide](absent.md).\n\n## Result\n\nDone.",
  );
  reject(root, process.execPath, [resolve("scripts/check-guides.mjs")], /guide\.md missing absent\.md/);
}

/**
 * Run every negative check before removing the generated test tree and its build products.
 * @param {string} probe - Current host analyzer.
 */
export function checkFaults(probe) {
  mkdirSync("dist", { recursive: true });
  const root = mkdtempSync(resolve("dist/quality-faults-"));
  try {
    assert.throws(
      () => checkFile("src/controllers/task.ts", 'query("SELECT * FROM actions")'),
      /task.ts -> SQL/,
    );
    rustFaults(root, probe);
    missingTest(root);
    staleFiles(root);
    console.log(
      "Detected formatting, documentation, dependency, cognitive, coverage, binding and guide faults.",
    );
  } finally {
    rmSync(root, { recursive: true });
  }
}
