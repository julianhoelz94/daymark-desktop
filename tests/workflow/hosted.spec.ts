/** @file A private repository can decline or cancel hosted setup without contacting a service. */
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

test("hosted pairing is opt-in and an unsafe address never leaves the offline host", async ({
  page,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-hosted-"));
  const host = worker(profile);
  const marker = "Offline " + (process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID());
  try {
    await host.attach(page);
    await page.locator("#protected-create").click();
    await page.locator("#protection-submit").click();
    await page.locator("#topic").fill(marker);
    await page.locator("#topic").press("Enter");
    await page.locator("#file-options").click();
    await page.locator("#hosted-open").click();
    const modal = page.locator("#hosted-dialog");
    await expect(modal).toContainText(/Repository [0-9a-f]{8}-/);
    await expect(modal).toContainText(/This device [0-9a-f]{8}-/);
    await expect(page.locator("#hosted-sign-in")).toBeDisabled();
    await page.locator("#hosted-site").fill("http://insecure.invalid");
    await page.locator("#hosted-consent").check();
    await page.locator("#hosted-sign-in").click();
    await expect(modal.locator(".dialog-error")).toContainText("invalid data");
    await expect(page.locator("#hosted-pair")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await page.locator("#meeting").fill(marker);
    await page.locator("#meeting").press("Enter");
    await expect(page.locator("#meeting-name")).toHaveText(marker, { timeout: 20000 });
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
