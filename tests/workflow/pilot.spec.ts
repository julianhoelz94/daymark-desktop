/** @file Pilot rehearsal using fictional work, real SQLite, keyboard commands and separate windows. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const source = "Garden " + seed;
const alternate = "Paper " + seed;
const task = "Print the guide " + seed;
const answer = "Confirm the marigolds " + seed;

/**
 * Save an answer and create work with a plan distinct from its deadline.
 * @param page - Keyboard-focused empty picker on a disposable directory.
 * @returns Identities from the committed document.
 */
async function capture(page: Page) {
  await expect(page.locator("#create")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#topic")).toBeFocused();
  await page.keyboard.insertText(source);
  await page.keyboard.press("Enter");
  await expect(page.locator("#meeting")).toBeFocused();
  await page.keyboard.insertText("Review " + seed);
  await page.keyboard.press("Enter");
  await expect(page.locator("#add-point")).toBeFocused();
  await page.keyboard.insertText("Which flowers?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".agenda-response")).toBeFocused();
  await page.keyboard.insertText(answer);
  await page.keyboard.press("Enter");
  await expect(page.locator("#saved-reply")).toHaveText(answer);
  const reply = await page.locator("#saved-reply").getAttribute("data-id");
  await page.locator("#link-reply-" + reply).press("Enter");
  await expect(page.locator("#task")).toBeFocused();
  await page.keyboard.insertText(task);
  await page.locator("#plan").fill("02.01.2032");
  await page.locator("#deadline").fill("07.01.2032");
  await page.locator("#deadline").press("Enter");
  await expect(page.locator("#action-name")).toHaveText(task);
  const id = await page.locator("#action-name").getAttribute("data-id");
  const first = await page.locator("#topics").inputValue();
  await page.locator("#move-to").fill("05.01.2032");
  await page.locator("#move-to").press("Enter");
  await expect(page.locator("#planned-days")).toHaveText("05.01.2032");
  await expect(page.locator("#due-date")).toHaveText("07.01.2032");
  expect(id).toBeTruthy();
  expect(reply).toBeTruthy();
  return { id: id!, reply: reply!, first };
}

/**
 * Reuse the same display title and discuss the first task from a different topic.
 * @param page - Active task detail.
 * @param id - Stable identifier of the task being discussed.
 */
async function secondTopic(page: Page, id: string) {
  if (await page.locator("#topic").isHidden()) await page.locator("#topic-new").click();
  await page.locator("#topic").fill(alternate);
  await page.locator("#topic").press("Enter");
  await page.locator("#meeting").fill("Briefing " + seed);
  await page.locator("#meeting").press("Enter");
  await page.locator("#add-point").fill("Print quantities");
  await page.locator("#agenda-task").selectOption(id);
  await page.locator("#add-point").press("Enter");
  await expect(page.locator("#saved-point")).toHaveText("Print quantities");
  await page.locator("#new-task").click();
  await page.locator("#task").fill(task);
  await page.locator("#task").press("Enter");
  await expect(page.locator("#action-name")).toHaveText(task);
  const settings = page.locator("#topic-settings");
  await settings.locator("summary").click();
  await page.locator("#topic-up").click();
  await expect(page.locator("#topic-up")).toBeDisabled();
  await page.locator("#topic-color").fill("#1771c8");
  await expect(page.locator("#topic-color")).toHaveValue("#1771c8");
  await page.locator("#topic-name").fill(alternate + " revised");
  await page.locator("#topic-save").click();
  await expect(page.locator("#topics")).toContainText(alternate + " revised");
  await page.locator("#topic-archive").click();
  await expect(page.locator("#new-task")).toBeHidden();
  await page.locator("#topic-archive").click();
  await expect(page.locator("#new-task")).toBeVisible();
  await combined(page, id);
}

/**
 * Verify a cross-topic reference does not duplicate work and its badges match the source.
 * @param page - Reopened repository or a recently edited one.
 * @param id - Saved action in the first topic.
 */
async function combined(page: Page, id: string) {
  await page.locator("#topics").selectOption("*");
  const tasks = page.locator("#actions .owned");
  await expect(tasks).toHaveCount(2);
  if (await tasks.first().isHidden()) await page.locator("#tasks-open").click();
  await expect(tasks.first()).toBeVisible();
  await expect(tasks.last()).toBeVisible();
  await expect(page.locator("#meetings .owned")).toHaveCount(2);
  await expect(tasks.locator("span")).toHaveText([source, alternate + " revised"]);
  await expect(tasks.last()).toHaveCSS("border-inline-start-color", "rgb(23, 113, 200)");
  await expect(tasks.first()).toHaveAttribute("data-id", id);
}

/**
 * Look up a reply by keyboard while the same action is visible on the calendar.
 * @param left - Detached local meeting document.
 * @param right - Independent calendar document.
 * @param record - Original identities retained across worker restart.
 */
async function compare(left: Page, right: Page, record: Awaited<ReturnType<typeof capture>>) {
  await right.locator("#topics").selectOption(record.first);
  if (await right.locator("#actions button").isHidden()) await right.locator("#tasks-open").click();
  await right.locator("#actions button").click();
  await right.locator("#week-show").click();
  await expect(right.locator('.week-card[data-day="2032-01-05"]')).toContainText(task);
  await expect(right.locator('.week-card[data-day="2032-01-07"]')).toContainText("Due");
  const query = left.locator("#search-query");
  await query.fill("marigolds " + seed);
  await expect(left.locator("#search-results button")).toHaveCount(1);
  await query.press("ArrowDown");
  await left.keyboard.press("Enter");
  await expect(left.locator("#reply-" + record.reply)).toBeFocused();
  await expect(left.locator("#linked-actions button")).toHaveAttribute("data-id", record.id);
  await left.locator("#linked-actions button").click();
  await expect(left.locator("#planned-days")).toHaveText("05.01.2032");
  await expect(left.locator("#due-date")).toHaveText("07.01.2032");
  await expect(right.locator("#week-grid")).toBeVisible();
}

test("rehearse a two-topic offline pilot through a forced stop and two independent views", async ({
  browser,
}, info) => {
  console.log("Portable pilot seed", seed);
  const root = mkdtempSync(join(tmpdir(), "daymark-pilot-"));
  const context = await browser.newContext({ offline: true, viewport: { width: 1366, height: 930 } });
  const external: string[] = [];
  context.on("request", (request) => {
    if (!request.url().startsWith("file:")) external.push(new URL(request.url()).protocol);
  });
  let host = worker(root);
  try {
    const active = await context.newPage();
    await host.attach(active);
    const record = await capture(active);
    await secondTopic(active, record.id);
    await host.stop(true);
    await active.close();
    host = worker(root);
    const left = await context.newPage();
    await host.attach(left);
    await left.locator("#open").click();
    await combined(left, record.id);
    await left.locator("#new-window").click();
    const right = await context.newPage();
    await host.attach(right, "second");
    await compare(left, right, record);
    if (process.env.DAYMARK_CAPTURE_PILOT === "1")
      await right.screenshot({ path: info.outputPath("planner.png"), fullPage: true });
    await left.locator("#source-reply").click();
    await expect(left.locator("#saved-reply")).toHaveText(answer);
    if (process.env.DAYMARK_CAPTURE_PILOT === "1")
      await left.screenshot({ path: info.outputPath("meeting.png"), fullPage: true });
    await left.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect(left.locator("#saved-reply")).toBeVisible();
    await expect(left.locator("#close")).toBeEnabled();
    expect(external).toEqual([]);
  } finally {
    await context.close();
    await host.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
