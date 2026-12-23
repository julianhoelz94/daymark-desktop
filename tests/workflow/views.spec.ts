/** @file Track a real saved occurrence through status changes, a Sunday, goal progress and restart. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const title = "Check the spring cover " + seed;
const date = "2026-03-01";

/**
 * Edit from a weekly card. The one deadline will share its existing planned day.
 * @param page - Offline window with the Rust worker attached.
 * @returns Task and occurrence identities allocated by the service.
 */
async function prepare(page: Page) {
  await page.locator("#create").click();
  await page.locator("#topic").fill("Proofs " + seed);
  await page.locator("#topic").press("Enter");
  await page.locator("#new-task").click();
  await page.locator("#task").fill(title);
  await page.locator("#plan").fill("01.03.2026");
  await page.locator("#save-action").click();
  await expect(page.locator("#action-name")).toHaveText(title);
  await page.locator("#views-estimate").fill("35");
  await page.locator("#views-estimate").press("Enter");
  await expect(page.locator("#views-estimate-form")).toBeVisible();
  await page.locator("#week-show").click();
  const card = page.locator(".week-card");
  await expect(card).toHaveAttribute("data-role", "plan");
  const task = (await card.getAttribute("data-id"))!;
  const occurrence = (await card.getAttribute("data-occurrence"))!;
  await card.locator(".week-title").click();
  await page.locator("#week-status").selectOption("waiting");
  await expect(page.locator("#week-status")).toHaveValue("waiting");
  await page.locator("#week-due").fill("01.03.2026");
  await page.locator("#week-due").press("Enter");
  await expect(page.locator("#due-date")).toHaveText("01.03.2026");
  await page.locator("#week-show").click();
  await expect(card).toHaveAttribute("data-role", "both");
  await expect(card).toHaveAttribute("data-status", "waiting");
  return { task, occurrence };
}

/**
 * Check the outer document and ensure neighboring commands don't overlap at doubled text size.
 * @param page - Visible projection.
 */
async function checkFit(page: Page): Promise<void> {
  if (process.env.DAYMARK_CAPTURE_VIEWS === "1") {
    const name = await page.locator(".views-bar [aria-current]").getAttribute("id");
    await page.screenshot({ path: test.info().outputPath(name + ".png") });
  }
  const fits = await page.evaluate(async () => {
    const root = document.documentElement;
    const wide = Array.from(document.querySelectorAll(".views-board,.views-scroll")).every(
      (item) => item.scrollWidth <= item.clientWidth + 1,
    );
    root.style.fontSize = "200%";
    await document.fonts.ready;
    const rects = Array.from(
      document.querySelectorAll(".views-tools > :is(button,select,form,label), .views-controls > *"),
      (item) => item.getBoundingClientRect(),
    );
    const separate = rects.every((r, i) =>
      rects
        .slice(i + 1)
        .every((b) => r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom),
    );
    const fit = root.scrollWidth <= root.clientWidth + 1;
    root.style.removeProperty("font-size");
    return { wide, fit, separate };
  });
  expect(fits).toEqual({ wide: true, fit: true, separate: true });
}

/**
 * The same full card must retain status, estimates and both date roles under each projection.
 * @param page - Active document.
 * @param task - Task key.
 * @param occurrence - Calendar instance.
 */
async function verify(page: Page, task: string, occurrence: string): Promise<void> {
  const row = page.locator(".views-card");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-id", task);
  await expect(row).toHaveAttribute("data-occurrence", occurrence);
  await expect(row).toHaveAttribute("data-status", "waiting");
  await expect(row).toContainText("Due 01.03.2026");
  await expect(row).toContainText("Planned 01.03.2026");
  await expect(row).toContainText("35 min");
  await checkFit(page);
}

/**
 * Create a task-to-goal link, then inspect progress through the linked ID after a status change.
 * @param page - Active view.
 * @param task - Stable task to link.
 * @param occurrence - Instance whose progress changes.
 */
async function linkGoal(page: Page, task: string, occurrence: string): Promise<void> {
  await page.locator("#views-goals").click();
  await page.locator("#views-title").fill("Spring edition " + seed);
  await page.locator("#views-title").press("Enter");
  await page.locator(".views-goal select").selectOption(task);
  await page.getByRole("button", { name: "Link task", exact: true }).click();
  await expect(page.locator(".views-goal")).toContainText(title);
  await page.locator("#views-review").click();
  await verify(page, task, occurrence);
  await expect(page.locator(".views-goal")).toContainText("0 of 1 completed");
  await page.locator(".views-status").selectOption("completed");
  await expect(page.locator(".views-goal")).toContainText("1 of 1 completed");
  await page.locator("#views-board").click();
  await expect(page.locator(".views-card")).toHaveCount(0);
  await page.locator("#views").getByLabel("Include completed and not relevant").check();
  await expect(page.locator(".views-card")).toHaveAttribute("data-status", "completed");
  const move = page.locator(".views-move select");
  await move.focus();
  await expect(move).toBeFocused();
  await move.selectOption("waiting");
  await expect(page.locator('[data-state="waiting"] .views-card')).toHaveCount(1);
  await move.selectOption("completed");
  await expect(page.locator('[data-state="completed"] .views-card')).toHaveCount(1);
}

test("retain a task across Week, Board, Today, Month and Review in an offline repository", async ({
  page,
}) => {
  console.log("Projection workflow seed", seed);
  const profile = mkdtempSync(join(tmpdir(), "daymark-views-"));
  let host = worker(profile);
  try {
    await host.attach(page);
    const { task, occurrence } = await prepare(page);
    await page.locator("#views-open").click();
    await page.setViewportSize({ width: 900, height: 700 });
    await verify(page, task, occurrence);
    await page.locator("#views-today").click();
    await verify(page, task, occurrence);
    await expect(page.locator(".views-census")).toContainText("1 open · 1 planned · 1 due");
    await page.locator("#views-month").click();
    await expect(page.locator(".views-cell")).toHaveCount(42);
    await page.setViewportSize({ width: 700, height: 560 });
    await expect(page.locator("#sidebar")).toBeHidden();
    const grid = page.locator(".views-month");
    const item = page.locator(".views-month-item");
    const top = await grid.evaluate((node) => node.getBoundingClientRect().top);
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(160);
    expect(await grid.evaluate((node) => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(560);
    if (process.env.DAYMARK_CAPTURE_VIEWS === "1") {
      await page.screenshot({ path: test.info().outputPath("views-month-grid.png") });
    }
    await item.press("Enter");
    await expect(item).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#views-selection")).toBeFocused();
    expect(await grid.evaluate((node) => node.getBoundingClientRect().top)).toBeCloseTo(top);
    await page.keyboard.press("Escape");
    await expect(item).toBeFocused();
    await expect(page.locator("#views-selection")).toHaveCount(0);
    await expect(item).toHaveAttribute("aria-pressed", "true");
    await item.press("Enter");
    await page.locator("#views-more").click();
    await verify(page, task, occurrence);
    await expect(item).toHaveAttribute("aria-pressed", "true");
    await page.locator("#views-week").click();
    await expect(page.locator(".week-selected")).toHaveAttribute("data-day", date);
    await expect(page.locator(".week-card")).toHaveAttribute("data-occurrence", occurrence);
    await expect(page.locator(".week-card")).toHaveAttribute("data-current", "true");
    await page.setViewportSize({ width: 1366, height: 850 });
    // Quick find opens a collapsed rail and leaves a visible rail open during resize.
    await page.keyboard.press("Control+k");
    await page.locator("#command-query").fill("Find in the sidebar");
    await page.keyboard.press("Enter");
    await expect(page.locator("#search-query")).toBeFocused();
    await expect(page.locator("#views-open")).toBeVisible();
    await page.locator("#views-open").click();
    await page.locator("#views-review").click();
    await verify(page, task, occurrence);
    await linkGoal(page, task, occurrence);
    await host.stop(true);
    host = worker(profile);
    const reopened = await page.context().newPage();
    await host.attach(reopened);
    await reopened.locator("#open").click();
    await reopened.locator("#views-open").click();
    await reopened.locator("#views-review").click();
    await expect(reopened.locator(".views-goal")).toContainText("1 of 1 completed");
    await expect(reopened.locator(".views-card")).toHaveAttribute("data-occurrence", occurrence);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
