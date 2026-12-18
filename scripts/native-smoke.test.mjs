/** @file Exercise the pipe protocol with disposable Node processes, without a desktop or WebView. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { observe } from "./native-smoke.mjs";

/**
 * Observe a short-lived stand-in for the native smoke driver.
 * @param {string} source - In-memory program for the child process.
 * @param {number} timeout - Maximum runtime in milliseconds.
 * @returns {Promise<object>} Measurements on a clean handshake.
 */
function simulate(source, timeout = 10000) {
  const started = performance.now();
  return observe(spawn(process.execPath, ["-e", source]), started, 10, timeout);
}

test("measures a ready process and requests a clean exit over stdin", async () => {
  const sample = await simulate(`
    console.log("DAYMARK_READY 123.4.5");
    process.stdin.once("data", (chunk) => process.exit(chunk.toString() === "QUIT\\n" ? 0 : 1));
  `);
  assert.equal(sample.webview, "123.4.5");
  assert(sample.readyMs > 0);
  assert(sample.rootRssBytes > 0);
});

test("exit without a usable picker cannot pass", async () => {
  await assert.rejects(simulate("process.exit(0)"), /before readiness/);
});

test("a startup message cannot replace a readiness signal", async () => {
  await assert.rejects(simulate('console.log("Starting"); process.stdin.resume()'), /Expected picker/);
});

test("a hung driver is stopped", async () => {
  await assert.rejects(simulate("setInterval(() => {}, 1000)", 300), /before readiness/);
});

test("a crash during shutdown cannot pass", async () => {
  await assert.rejects(
    simulate(`
    console.log("DAYMARK_READY 123.4.5");
    process.stdin.once("data", () => process.exit(2));
  `),
    /shutdown/,
  );
});
