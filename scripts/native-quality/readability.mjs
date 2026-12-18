/** @file Enforce cognitive limits across real Rust functions, closures, tests and build scripts. */

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { run } from "../rust-trial/run.mjs";

/**
 * Validate each measured space, including functions nested inside implementations and closures.
 * @param {string} file - Repository-relative path.
 * @param {object} space - Parsed analyzer report or nested space.
 * @returns {object[]} Flattened function measurements with source locations.
 */
function functions(file, space) {
  const children = space.spaces.flatMap((child) => functions(file, child));
  if (space.kind !== "function") return children;
  const score = space.metrics.cognitive.sum;
  const location = file + ":" + space.start_line + " " + space.name;
  assert(Number.isSafeInteger(score), location + " missing cognitive score");
  return [{ name: space.name, score, location }, ...children];
}

/**
 * Check every ordinary function declaration against the analyzer inventory.
 * @param {string} file - Source file to inspect.
 * @param {object[]} measured - Reported functions from this file.
 */
function verifyInventory(file, measured) {
  const source = readFileSync(file, "utf8");
  const names = measured.map((item) => item.name);
  const declarations = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:unsafe|const|async)\s+)*fn\s+(\w+)[^{;]*\{/gm;
  for (const [, name] of source.matchAll(declarations)) {
    const index = names.indexOf(name);
    assert(index >= 0, file + " missing function score for " + name);
    names.splice(index, 1);
  }
}

/**
 * Measure project files using the same cognitive field as the calibration trial.
 * @param {string} probe - Locally built analyzer.
 * @param {string[]} files - Files in the maintained inventory, including tests.
 * @returns {string} Worst function and file scores with paths and limits.
 * @throws If any measurement is missing or exceeds a limit.
 */
export function readability(probe, files) {
  assert(files.length, "Empty Rust inventory");
  const failures = [];
  let worstFile = { score: -1 },
    worstFunction = { score: -1 };
  for (const file of files) {
    const tree = JSON.parse(run(".", probe, [file]));
    const score = tree.metrics.cognitive.sum;
    assert(Number.isSafeInteger(score), file + " missing cognitive score");
    if (score > worstFile.score) worstFile = { score, location: file };
    if (score > 80) failures.push(file + ":1 file cognitive " + score + " (limit 80)");
    const measured = functions(file, tree);
    verifyInventory(file, measured);
    for (const item of measured) {
      if (item.score > worstFunction.score) worstFunction = item;
      if (item.score > 15)
        failures.push(item.location + " function cognitive " + item.score + " (limit 15)");
    }
  }
  assert(worstFunction.score >= 0, "No Rust functions measured");
  const summary = `Rust cognitive maximum function ${worstFunction.score}/15 at ${worstFunction.location}, file ${worstFile.score}/80 at ${worstFile.location}`;
  if (failures.length) throw Error(summary + "\n" + failures.join("\n"));
  return summary;
}

/**
 * Enumerate all Rust sources outside Cargo outputs and generated Tauri schemas.
 * @returns {string[]} Relative file names in stable order.
 */
export function rustFiles() {
  const crates = "{native-core,src-tauri,tools/rust-quality}";
  const files = globSync(crates + "/**/*.rs", { exclude: [crates + "/target/**", "src-tauri/gen/**"] });
  return files.map((file) => file.replaceAll("\\", "/")).sort();
}
