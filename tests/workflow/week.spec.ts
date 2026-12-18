/** @file Move planned work across a DST weekend, then reopen in another time zone. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const title = "Check the final proofs for the outdoor display " + seed;

/**
 * Save two planned days and an independent deadline using German date entry.
 * @param page - Offline window with an unbound host.
 */
async function prepare(page: Page) {
  await page.locator("#create").click();
  await page.locator("#topic").fill("Studio " + seed);
  await page.locator("#topic").press("Enter");
  await page.locator("#new-task").click();
  await page.locator("#task").fill(title);
  await page.locator("#plan").fill("27.03.2026");
  await page.locator("#deadline").fill("02.04.2026");
  await page.locator("#save-action").click();
  await page.locator("#week-add").fill("31.03.2026");
  await page.locator("#week-add").press("Enter");
  await expect(page.locator("#planned-days")).toHaveText("27.03.2026, 31.03.2026");
  await page.locator("#week-show").click();
  const card = page.locator(".week-card[data-day='2026-03-27']");
  await expect(card).toHaveAttribute("draggable", "true");
  await expect(card.locator(".week-title")).toHaveText(title);
  // dragTo measures from the padding edge. Keep the grab eight pixels from the outer edge,
  // like the multi-plan gesture, clear of the completion toggle.
  const x = await card.evaluate((row) => 8 - row.clientLeft);
  await card.dragTo(page.locator("#week-next-monday"), { sourcePosition: { x, y: 8 } });
}

/**
 * Inspect the displayed dates as text and compare all three occurrence IDs.
 * @param page - Offline Week view.
 * @returns Stable occurrence ID.
 */
async function verify(page: Page) {
  const cards = page.locator(".week-card");
  await expect(cards).toHaveCount(3);
  await expect(page.locator(".week-card[data-role=plan]")).toHaveCount(2);
  const due = page.locator(".week-card[data-role=due]");
  await expect(due).toHaveAttribute("data-day", "2026-04-02");
  await expect(due).toContainText("Planned for 30.03.2026, 31.03.2026");
  await expect(due.locator(".week-pick")).toHaveText("Plan");
  const id = await due.getAttribute("data-occurrence");
  expect(id).toBeTruthy();
  expect(
    await cards.evaluateAll((items) => items.map((item) => item.getAttribute("data-occurrence"))),
  ).toEqual([id, id, id]);
  expect(
    await page
      .locator(".week-title")
      .evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth + 1)),
  ).toBe(true);
  return id;
}

test("Friday moves to Monday and both plans survive a restart in a different time zone", async ({
  browser,
}, info) => {
  console.log("Week workflow seed", seed);
  const profile = mkdtempSync(join(tmpdir(), "daymark-week-"));
  let host = worker(profile);
  try {
    const first = await browser.newPage({
      offline: true,
      timezoneId: "Europe/Berlin",
      viewport: { width: 900, height: 700 },
    });
    await host.attach(first);
    await prepare(first);
    const id = await verify(first);
    await first.screenshot({ path: info.outputPath("week.png"), fullPage: true });
    await first.locator("#close").click();
    await expect(first.locator("#open")).toBeVisible();
    await first.close();
    await host.stop();
    host = worker(profile);
    const second = await browser.newPage({
      offline: true,
      timezoneId: "America/Los_Angeles",
      viewport: { width: 600, height: 480 },
    });
    await host.attach(second);
    await second.locator("#open").click();
    // Reopen the saved week first, then verify the same task through its detail view.
    expect(await verify(second)).toBe(id);
    await second.locator("#week-back").click();
    await expect(second.locator("#planned-days")).toHaveText("30.03.2026, 31.03.2026");
    await expect(second.locator("#due-date")).toHaveText("02.04.2026");
    await second.locator("#week-show").click();
    expect(await verify(second)).toBe(id);
    await second.locator(".week-card[data-role=due] .week-pick").press("Enter");
    await expect(second.locator("#week-card-date")).toBeFocused();
    await second.locator("#week-card-date").press("Enter");
    await expect(second.locator(".week-card[data-role=both]")).toHaveCount(1);
    await second.close();
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
