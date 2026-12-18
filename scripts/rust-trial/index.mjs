/** @file Replay the Rust quality decision on synthetic fixtures independently of the app build. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { checkComplexity } from "./complexity.mjs";
import { checkCoverage } from "./coverage.mjs";
import { checkDocs } from "./docs.mjs";
import { run } from "./run.mjs";

const probes = { complexity: checkComplexity, docs: checkDocs, coverage: checkCoverage };
const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(probes);
const version = run(".", "rustc", ["--version"]).trim();
console.log(process.platform, process.arch, process.version, version);
assert.match(version, /^rustc 1\.100\.1 /, "Use Rust 1.100.1 for this trial");
mkdirSync("dist", { recursive: true });

for (const name of names) {
  assert(Object.hasOwn(probes, name), "Choose complexity, docs or coverage");
  const directory = mkdtempSync(resolve("dist", "rust-" + name + "-"));
  console.log("Reproduce with npm run rust:trial -- " + name);
  const started = performance.now();
  try {
    probes[name](directory);
  } catch (error) {
    console.error("Inspect synthetic fixtures in " + directory);
    throw error;
  }
  rmSync(directory, { recursive: true });
  console.log(name + " matched expectations in " + Math.round(performance.now() - started) + " ms");
}
