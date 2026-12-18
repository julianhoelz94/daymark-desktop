/** @file Exercise the exact picker asset build in a fresh directory and on top of a prior build. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { verifyBuild } from "./verify-release.mjs";

/**
 * Verify the files before Tauri embeds them. Include names and bytes in the comparison.
 * @param {string} folder - Disposable asset directory.
 * @returns {string[]} Asset names with digests.
 */
function inventory(folder) {
  return readdirSync(folder)
    .sort()
    .map((name) => {
      assert(!/\.(?:daymark|daymark-backup|sqlite|db)$/i.test(name));
      const data = readFileSync(join(folder, name));
      verifyBuild(data, "");
      return name + " " + createHash("sha256").update(data).digest("hex");
    });
}

test("upgrading the picker replaces stale content and rejects a bundled sample repository", () => {
  const cwd = mkdtempSync(join(tmpdir(), "daymark-assets-"));
  /** Run the production bundler in a disposable working tree.
   * @returns The exit status and output from the build process.
   */
  const build = () => spawnSync(process.execPath, [resolve("scripts/build.mjs")], { cwd });
  const assets = join(cwd, "dist/native");
  try {
    for (const dir of ["native-ui", "src"]) cpSync(dir, join(cwd, dir), { recursive: true });
    assert.equal(build().status, 0);
    const clean = inventory(assets);
    assert(clean.some((entry) => entry.startsWith("picker.js ")));
    writeFileSync(join(assets, "picker.js"), "DAYMARK_SMOKE_OLD");
    writeFileSync(join(assets, "picker.css"), "/* obsolete */");
    assert.equal(build().status, 0);
    assert.deepEqual(inventory(assets), clean);
    writeFileSync(join(assets, "generated.daymark"), "synthetic");
    const refused = build();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr.toString(), /Unexpected file in dist\/native/);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});
