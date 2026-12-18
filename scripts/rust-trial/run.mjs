/** @file Run pinned Rust probes with argument arrays and a disposable working directory. */

import { spawnSync } from "node:child_process";

/**
 * Execute a probe, preserving failed compiler diagnostics for assertions.
 * @param {string} cwd - Temporary fixture directory.
 * @param {string} command - Tool executable.
 * @param {string[]} args - Raw command arguments.
 * @param {Record<string, string>} env - Additional environment variables for this child only.
 * @returns Child process status, output and diagnostics.
 * @throws If the tool is missing or terminated abnormally.
 */
export function invoke(cwd, command, args, env = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  if (result.signal) throw Error(command + " terminated by " + result.signal);
  return result;
}

/**
 * Require a successful probe and show any tool failure in the test log.
 * @param {string} cwd - Temporary fixture directory.
 * @param {string} command - Tool executable.
 * @param {string[]} args - Raw command arguments.
 * @param {Record<string, string>} env - Additional environment variables for this child only.
 * @returns {string} Standard output.
 * @throws If the command fails.
 */
export function run(cwd, command, args, env = {}) {
  const { status, stdout, stderr } = invoke(cwd, command, args, env);
  if (status !== 0) throw Error(`${command} ${args.join(" ")}\n${stdout}\n${stderr}`);
  return stdout;
}
