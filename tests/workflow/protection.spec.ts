/** @file Offline protection drill using the actual Rust owner and generated chooser paths. */
import { expect, test, type Page } from "@playwright/test";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";
import { worker } from "./worker";

/**
 * Verify that no repository, temporary sidecar or diagnostic contains readable synthetic text.
 * @param folder - Disposable profile.
 * @param marker - Generated private topic.
 */
function scan(folder: string, marker: string): void {
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const local = join(folder, name);
    if (!statSync(local).isFile()) continue;
    const bytes = readFileSync(local);
    expect(bytes.includes(Buffer.from(marker))).toBe(false);
    expect(bytes.includes(Buffer.from("SQLite format 3"))).toBe(false);
  }
}

/**
 * Start a protected file, save work and create a manual encrypted copy.
 * @param page - Offline renderer.
 * @param profile - Isolated source folder.
 * @param marker - Literal value to scan for.
 */
async function capture(page: Page, profile: string, marker: string): Promise<void> {
  const host = worker(profile);
  try {
    await host.attach(page);
    await page.locator("#protected-create").click();
    await expect(page.locator(".protection-warning")).toContainText("permanent loss");
    await page.locator("#protection-submit").click();
    await page.locator("#topic").fill(marker);
    await page.locator("#topic").press("Enter");
    await page.locator("#meeting").fill(marker);
    await page.locator("#meeting").press("Enter");
    await expect(page.locator("#meeting-name")).toHaveText(marker, { timeout: 20000 });
    await page.locator("#file-options").click();
    await page.locator("#backup").click();
    await expect(page.locator("#status")).toContainText("Verified revision", { timeout: 20000 });
    scan(profile, marker);
  } finally {
    await host.stop(true);
  }
}

/**
 * Open a transferred encrypted copy using only its separate recovery file on a fresh profile.
 * @param page - Unbound picker.
 * @param profile - No profile settings or provider credentials.
 * @param marker - Expected restored content.
 */
async function recover(page: Page, profile: string, marker: string): Promise<void> {
  const host = worker(profile);
  try {
    await host.attach(page);
    await page.locator("#protected-open").click();
    await page.locator("#protection-submit").click();
    await expect(page.locator(".dialog-error")).toContainText("Could not unlock");
    await expect(page.locator("body")).not.toContainText(marker);
    await page.locator("#protection-method").selectOption("recovery");
    await page.locator("#protection-submit").click();
    await expect(page.locator("#meeting-name")).toHaveText(marker, { timeout: 20000 });
    await page.locator("#compose-point").click();
    await page.locator("#add-point").fill(marker);
    await page.locator("#add-point").press("Enter");
    await expect(page.locator("#saved-point")).toHaveText(marker, { timeout: 20000 });
    scan(profile, marker);
  } finally {
    await host.stop();
  }
}

test("recover a protected copy on an empty offline profile after loss of the opening key", async ({
  page,
}) => {
  const first = mkdtempSync(join(tmpdir(), "daymark-protected-"));
  const second = mkdtempSync(join(tmpdir(), "daymark-recovery-"));
  const marker =
    "Private " +
    (process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID()) +
    " " +
    randomBytes(8).toString("hex");
  try {
    await capture(page, first, marker);
    const next = await page.context().newPage();
    await page.close();
    copyFileSync(join(first, "protected-backup.daymark"), join(second, "protected.daymark"));
    copyFileSync(join(first, "recovery.txt"), join(second, "recovery.txt"));
    await recover(next, second, marker);
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});
