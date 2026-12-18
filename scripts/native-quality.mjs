/** @file Check native code and its toolchain without opening the Daymark desktop application. */

import assert from "node:assert/strict";
import { join } from "node:path";
import { buildProbe } from "./rust-trial/complexity.mjs";
import { run } from "./rust-trial/run.mjs";
import { checkCoverage } from "./native-quality/coverage.mjs";
import { checkDependencies } from "./native-quality/dependencies.mjs";
import { checkFaults } from "./native-quality/faults.mjs";
import { readability, rustFiles } from "./native-quality/readability.mjs";

const desktopHost = ["win32", "darwin"].includes(process.platform);
const lintFlags = [
  "-Dwarnings",
  "-Dmissing-docs",
  "-Dclippy::missing-docs-in-private-items",
  "-Dclippy::missing-errors-doc",
  "-Dclippy::allow-attributes-without-reason",
];

/** Fail before a long build if the compiler, linter or matching LLVM tools are unavailable. */
function tools() {
  const version = run(".", "rustc", ["--version"]).trim();
  assert.match(version, /^rustc 1\.100\.1 /, "Select Rust 1.100.1 for Daymark");
  const bin = join(run(".", "rustc", ["--print", "target-libdir"]).trim(), "..", "bin");
  for (const command of ["cargo", "rustfmt", "rustdoc", "clippy-driver"])
    run(".", command, ["--version"]);
  for (const command of ["llvm-cov", "llvm-profdata"]) {
    run(".", join(bin, command + (process.platform === "win32" ? ".exe" : "")), ["--version"]);
  }
  console.log(version, process.platform, process.arch);
}

/**
 * Check native formatting, lint documentation, render rustdoc and run each crate's test mode.
 * @param {string} directory - Native package root.
 * @param {boolean} shell - Whether this is the platform-specific Tauri wrapper.
 */
function checkCrate(directory, shell) {
  console.log("Checking " + directory);
  run(directory, "cargo", ["fmt", "--all", "--check"]);
  if (shell && !desktopHost) {
    console.log(
      "Tauri compilation and shell tests require Windows or macOS. Their CI results remain required.",
    );
    return;
  }
  const options = shell ? ["--features", "smoke"] : [];
  run(directory, "cargo", ["clippy", "--locked", "--all-targets", ...options, "--", ...lintFlags]);
  run(directory, "cargo", ["doc", "--no-deps", "--locked", ...options], { RUSTDOCFLAGS: "-Dwarnings" });
  const mode = shell ? [] : ["--doc"];
  console.log(run(directory, "cargo", ["test", "--locked", ...mode]));
}

/** Apply the same native checks locally and on the two hosted runner platforms. */
function check() {
  tools();
  checkDependencies();
  console.log(run(".", process.execPath, ["scripts/operations.mjs", "--check"]));
  const probe = buildProbe();
  checkFaults(probe);
  console.log(readability(probe, rustFiles()));
  checkCrate("src-tauri", true);
  checkCrate("native-core", false);
  checkCoverage();
}

try {
  check();
} catch (error) {
  if (error.code === "ENOENT")
    console.error("Missing tool or file: " + error.path + ". Check rustup components and PATH.");
  console.error(error.message);
  console.error("Reproduce with npm run check:all. See docs/technical/native-quality.md.");
  process.exitCode = 1;
}
