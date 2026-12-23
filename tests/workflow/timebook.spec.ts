/** @file Fixed local morning across two windows and a complete process restart. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

/** Create a calendar task, time two intervals and verify no automatic daily credit.
 * @param page - Offline synthetic repository.
 */
async function intervals(page: Page) {
  await page.locator("#create").click();
  await page.locator("#topic").fill("Year-end");
  await page.locator("#topic").press("Enter");
  await page.locator("#new-task").click();
  await page.locator("#task").fill("Proof " + (process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID()));
  await page.locator("#plan").fill("01.01.2027");
  await page.locator("#save-action").click();
  await page.locator("#week-show").click();
  const menu = page.locator(".week-card-controls > details");
  for (const step of ["Start focus", "Stop focus", "Resume focus", "Stop focus"]) {
    await menu.locator("summary").click();
    await menu.getByRole("button", { name: step, exact: true }).click();
    await expect(page.locator("main")).not.toHaveAttribute("inert", "");
  }
  await page.locator("#daily-hours").click();
  await expect(page.locator("#hours-date")).toHaveValue("01.01.2027");
  await expect(page.locator("#hours-total")).toHaveValue("");
  await page.getByRole("button", { name: "Yesterday", exact: true }).click();
  await page.locator("#hours-total").fill("7:35");
  await page.locator("#hours-mode").selectOption("morning");
  await expect(page.locator("#status")).toContainText("31.12.2026");
  await page.locator("#daily-hours").click();
  await expect(page.locator("#hours-date")).toHaveValue("31.12.2026");
  await expect(page.locator("#hours-total")).toHaveValue("7:35");
  await expect(page.locator(".hours output")).toHaveText("Unreported");
}

/** Review the last local day of the previous year.
 * @param page - Window on a shared owner.
 */
async function yesterday(page: Page) {
  await page.locator("#daily-hours").click();
  await page.getByRole("button", { name: "Yesterday", exact: true }).click();
  await expect(page.locator("#hours-date")).toHaveValue("31.12.2026");
}

/** Correct yesterday in another window, then reject an older competing report.
 * @param first - Initial window.
 * @param other - Shared file, independent document.
 */
async function correct(first: Page, other: Page) {
  await yesterday(first);
  await first.locator("#hours-total").fill("8:00");
  await yesterday(other);
  await expect(other.locator("#hours-total")).toHaveValue("0:00");
  await other.locator("#hours-total").fill("7:30");
  await other.locator("#hours-total").press("Enter");
  await expect(other.locator("dialog")).toHaveCount(0);
  await first.locator("#hours-total").press("Enter");
  await expect(first.locator("#status")).toContainText("changed in another window");
}

test("Focus, daily reporting, a concurrent correction and deduplicated reminder survive restart", async ({
  browser,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-hours-"));
  const context = await browser.newContext({ offline: true, timezoneId: "Europe/Berlin" });
  await context.clock.setFixedTime(new Date("2027-01-01T07:45:00Z"));
  let host = worker(profile);
  try {
    const first = await context.newPage();
    await host.attach(first);
    await intervals(first);
    await first.locator("#hours-total").fill("0:00");
    await first.locator("#hours-total").press("Enter");
    await first.locator("#new-window").click();
    await expect(first.locator("main")).not.toHaveAttribute("inert", "");
    const other = await context.newPage();
    await host.attach(other, "second");
    await correct(first, other);
    await first.close();
    await other.close();
    await host.stop();
    host = worker(profile);
    const after = await context.newPage();
    await host.attach(after);
    await after.locator("#open").click();
    await yesterday(after);
    await expect(after.locator("#hours-total")).toHaveValue("7:30");
    await expect(after.locator("#hours-mode")).toHaveValue("morning");
    await after
      .getByRole("dialog", { name: "Daily hours" })
      .getByRole("button", { name: "Today", exact: true })
      .click();
    await expect(after.locator("#hours-total")).toHaveValue("");
  } finally {
    await context.close();
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
