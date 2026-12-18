/** @file Exercise the hosted scenario script separately against the real Rust core in an offline browser. */
import { expect, test } from "@playwright/test";
import { randomInt } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseline } from "../../scripts/native-smoke.mjs";
import { compareCopy, digest, fixture, inspectStorage } from "../support/native-flow-storage.js";
import { worker } from "./worker.ts";

const script = readFileSync("tests/support/native-flow.js", "utf8");
const check = readFileSync("tests/support/smoke-ready.js", "utf8");

/**
 * Run one debug scenario with a fresh worker and isolated browser context.
 * @param {import("@playwright/test").Browser} browser - Playwright engine.
 * @param {string} profile - Synthetic workspace outside the checkout.
 * @param {object} scenario - Phase name and independent test records.
 * @returns {Promise<object>} Local pipe measurements including browser context creation.
 */
async function phase(browser, profile, scenario) {
  const started = performance.now();
  const host = worker(profile);
  const page = await browser.newPage({ offline: true });
  try {
    await page.addInitScript({ path: "tests/support/native-flow-network.js" });
    await host.attach(page);
    await page.evaluate(check);
    await expect(page).toHaveTitle("DAYMARK_READY");
    const readyMs = Math.round(performance.now() - started);
    await page.evaluate((value) => {
      window.daymarkCase = value;
    }, scenario);
    await page.evaluate(script);
    const title = await page.title();
    expect(title).toMatch(/^DAYMARK_DONE \d+ \d+ \d+ 0$/);
    const [, meetingMs, actionMs, moveMs] = title.split(" ").map(Number);
    return { readyMs, meetingMs, actionMs, moveMs };
  } finally {
    await host.stop();
    await page.close();
  }
}

test("validate the debug script and compare closed SQLite records independently", async ({
  browser,
}) => {
  const seed = process.env.DAYMARK_DRIVER_SEED
    ? Number(process.env.DAYMARK_DRIVER_SEED)
    : randomInt(1, 0x100000000);
  const data = fixture(seed);
  const count = Number(process.env.DAYMARK_DRIVER_SAMPLES ?? 1);
  expect(Number.isInteger(count) && count >= 1 && count <= 30).toBe(true);
  test.setTimeout(90000 + count * 30000);
  const samples = [];
  console.log("Offline driver seed", seed);
  for (let trial = 0; trial < count; trial++) {
    const profile = mkdtempSync(join(tmpdir(), "daymark-driver-"));
    try {
      samples.push(await phase(browser, profile, { run: "fresh", data }));
      const primary = join(profile, "primary.daymark");
      const backup = join(profile, "transfer.daymark-backup");
      const saved = inspectStorage(primary, seed);
      const original = digest(backup);
      if (trial === 0) {
        await phase(browser, profile, { run: "reopen", data });
        await phase(browser, profile, { run: "restore", data });
        expect(inspectStorage(primary, seed)).toEqual(saved);
        expect(digest(backup)).toBe(original);
        compareCopy(saved, inspectStorage(join(profile, "restored.daymark"), seed));
      }
    } finally {
      rmSync(profile, { force: true, recursive: true });
    }
  }
  console.log(
    "Offline browser and pipe only",
    browser.browserType().name(),
    browser.version(),
    JSON.stringify(baseline(samples)),
  );
});
