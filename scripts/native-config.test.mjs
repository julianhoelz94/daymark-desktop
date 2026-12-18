/** @file Guard the packaged picker against network dependencies and test-only release features. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));

/**
 * Check the small local-only configuration before any desktop process starts.
 * @param {object} candidate - Parsed Tauri configuration.
 * @throws If a development URL, extra window, remote asset source or downloader is allowed.
 */
function checkLocal(candidate) {
  assert.deepEqual(candidate.build, { frontendDist: "../dist/native" });
  assert.equal(candidate.app.windows.length, 1);
  const [picker] = candidate.app.windows;
  assert.equal(picker.url, "index.html");
  assert.equal(picker.create, false);
  assert.equal(picker.incognito, true);
  assert.equal(picker.dragDropEnabled, false);
  assert.equal(picker.devtools, false);
  assert.deepEqual(candidate.app.security.capabilities, []);
  assert.equal(candidate.bundle.windows.webviewInstallMode.type, "offlineInstaller");
  const rules = candidate.app.security.csp.split(/;\s*/);
  for (const key of ["default-src", "base-uri", "form-action", "frame-ancestors"])
    assert(rules.includes(key + " 'none'"), key);
  for (const key of ["script-src", "style-src", "img-src", "font-src"])
    assert(rules.includes(key + " 'self'"), key);
  assert(rules.includes("connect-src ipc: http://ipc.localhost"));
  assert.equal(rules.length, 9);
}

test("package one local page with no external service or downloader", () => checkLocal(config));

test("network-based startup and weakened asset policy are rejected", () => {
  const remote = "https://example.invalid/";
  for (const change of [
    (c) => (c.build.frontendDist = remote),
    (c) => (c.build.devUrl = remote),
    (c) => (c.app.security.csp = c.app.security.csp.replace("ipc:", remote)),
    (c) => (c.app.windows[0].url = remote),
    (c) => (c.app.security.csp += "; font-src " + remote),
    (c) => (c.bundle.windows.webviewInstallMode.type = "downloadBootstrapper"),
  ]) {
    const candidate = structuredClone(config);
    change(candidate);
    assert.throws(() => checkLocal(candidate), assert.AssertionError);
  }
});
