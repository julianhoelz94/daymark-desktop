/** @file Exercise grouped undo, a corrected reply and an independently edited linked task offline. */
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const title = "Paper selection " + seed;
const answer = "Try the blue stock " + seed;
const corrected = "Try the cream stock " + seed;

/**
 * Save a real form through its keyboard checkpoint.
 * @param page - Active offline window.
 * @param selector - Meeting control.
 * @param value - Synthetic text.
 */
async function enter(page: Page, selector: string, value: string) {
  const input = page.locator(selector);
  await input.fill(value);
  await input.press("Enter");
}

/**
 * Create a task on two days, move both at once and reverse them with one command.
 * @param page - New workspace.
 */
async function moveBatch(page: Page) {
  await page.locator("#create").click();
  await enter(page, "#topic", "Press " + seed);
  await enter(page, "#meeting", title);
  await enter(page, "#add-point", "Which stock?");
  await enter(page, ".agenda-response", answer);
  await page.locator('[id^="link-reply-"]').click();
  await page.locator("#task").fill("Order paper " + seed);
  await page.locator("#plan").fill("23.03.2026");
  await page.locator("#deadline").fill("27.03.2026");
  await page.locator("#save-action").click();
  await enter(page, "#week-add", "24.03.2026");
  await expect(page.locator("#planned-days")).toHaveText("23.03.2026, 24.03.2026");
  await page.locator("#week-show").click();
  await expect(page.locator(".planner-select")).toHaveCount(2);
  for (const button of await page.locator(".planner-select").all()) await button.click();
  await page.locator("#planner-day").click();
  await expect(page.locator('.week-card[data-day="2026-03-25"]')).toHaveCount(1);
  await page.locator("#week-undo").press("ControlOrMeta+z");
  await expect(page.locator('.week-card[data-day="2026-03-25"]')).toHaveCount(0);
  await expect(page.locator('.week-card[data-day="2026-03-23"]')).toHaveCount(1);
  await expect(page.locator('.week-card[data-day="2026-03-24"]')).toHaveCount(1);
  await page.locator("#meetings button").click();
}

/**
 * Keep the original meeting completion and reply identity while editing after completion.
 * @param page - Window showing the only saved meeting.
 * @returns Stable revision and user-visible completion time.
 */
async function correct(page: Page) {
  const reply = page.locator("#saved-reply");
  await page.getByRole("button", { name: "Complete meeting", exact: true }).click();
  const stamp = page.locator("#timeline-completed");
  await expect(stamp).toBeVisible();
  const completed = (await stamp.textContent())!;
  const id = (await reply.getAttribute("data-id"))!;
  await reply.click();
  await enter(page, "#reply-text-" + id, corrected);
  await expect(reply).toHaveText(corrected);
  await expect(stamp).toHaveText(completed);
  return { id, completed };
}

/**
 * Verify the original link before restoring only the older answer.
 * @param page - Window with the saved correction.
 * @param saved - Original identity and completion stamp.
 */
async function compare(page: Page, saved: Awaited<ReturnType<typeof correct>>) {
  await expect(page.locator("#saved-reply")).toHaveText(corrected);
  await page.locator("#linked-actions button").click();
  await expect(page.locator("#due-date")).toHaveText("27.03.2026");
  await page.locator("#source-reply").click();
  await page.getByRole("button", { name: "Meeting history" }).click();
  await page.locator("dialog.timeline section button").first().click();
  const details = page.locator("dialog.timeline").last();
  await expect(details).toContainText(answer);
  await expect(details).toContainText(corrected);
  await details.getByRole("button", { name: "Restore earlier wording" }).click();
  await expect(page.locator("#saved-reply")).toHaveText(answer);
  await expect(page.locator("#saved-reply")).toHaveAttribute("data-id", saved.id);
  await expect(page.locator("#timeline-completed")).toHaveText(saved.completed);
}

/**
 * Delete one meeting, independently finish its task, and restore the discussion alone.
 * @param page - Active meeting after correction.
 */
async function recycle(page: Page) {
  await page.getByRole("button", { name: "Delete meeting", exact: true }).click();
  await page.getByRole("button", { name: "Move to recycle bin" }).click();
  await expect(page.locator("#meetings button")).toHaveCount(0);
  await page.locator("#week-status").selectOption("completed");
  await expect(page.locator("#week-status")).toHaveValue("completed");
  await page.locator("#timeline-open").click();
  await page.getByRole("button", { name: "Recycle bin", exact: true }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  await page.getByRole("button", { name: /Restore deletion/ }).click();
  await expect(page.locator("#meetings button")).toHaveCount(1);
}

test("correct and recycle a completed meeting without changing its linked task", async ({ page }) => {
  console.log("Timeline workflow seed", seed);
  const profile = mkdtempSync(join(tmpdir(), "daymark-timeline-"));
  let host = worker(profile);
  try {
    await host.attach(page);
    await moveBatch(page);
    const saved = await correct(page);
    await host.stop(true);
    host = worker(profile);
    const next = await page.context().newPage();
    await page.close();
    await host.attach(next);
    await next.locator("#open").click();
    await compare(next, saved);
    await recycle(next);
    await next.locator("#close").click();
    await next.locator("#open").click();
    // Restoring the deletion kept its task active. Reopen that tab before following the source.
    await expect(next.locator("#week-status")).toHaveValue("completed");
    await next.locator("#source-reply").click();
    await expect(next.locator("#saved-reply")).toHaveText(answer);
    await expect(next.locator("#timeline-completed")).toHaveText(saved.completed);
    await next.locator("#linked-actions button").click();
    await expect(next.locator("#week-status")).toHaveValue("completed");
    await expect(next.locator("#planned-days")).toHaveText("23.03.2026, 24.03.2026");
    await next.locator("#source-reply").click();
    await expect(next.locator("#saved-reply")).toHaveAttribute("data-id", saved.id);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
