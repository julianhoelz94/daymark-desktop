/** @file Offline renderer-to-Rust denial, local preservation and opt-in enrollment boundary. */
import { test, expect } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { worker } from "./worker";

test("rejects insecure enrollment before network access and preserves local work", async ({ page }) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-remote-"));
  const host = worker(profile);
  try {
    await host.attach(page);
    await page.locator("#create").click();
    await page.locator("#topic").fill("Quiet studio");
    await page.locator("#topic").press("Enter");
    await page.locator("#meeting").fill("Ink review");
    await page.locator("#meeting").press("Enter");
    await expect(page.locator("#meeting-name")).toHaveText("Ink review");
    await page.locator("#file-options").click();
    await page.locator("#remote-open").click();
    const panel = page.locator("dialog.remote");
    await expect(panel).toContainText("create or load transfer keys");
    await panel.getByLabel("HTTPS collection URL").fill("http://example.invalid/probe");
    await panel.getByRole("button", { name: "Test and connect WebDAV" }).click();
    await expect(panel.locator(".dialog-error")).toContainText("full HTTPS folder URL");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.locator("#meeting-name")).toHaveText("Ink review");
    await expect(page.locator("#revision")).toHaveText("Revision 2");
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
