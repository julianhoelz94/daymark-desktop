/** @file Verify reply search across an offline restart and independent repositories with repeated titles. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const title = "Review " + seed;

/**
 * Save the same meeting title in each repository with distinct reply-only keywords.
 * @param page - Active offline document.
 * @param keyword - Unique synthetic phrase for this repository.
 * @returns Reply ID allocated by SQLite-backed commands.
 */
async function capture(page: Page, keyword: string): Promise<string> {
  await page.locator("#create").click();
  await page.locator("#topic").fill("Studio " + seed);
  await page.locator("#add-topic").click();
  await page.locator("#meeting").fill(title);
  await page.locator("#meeting").press("Enter");
  await page.locator("#add-point").fill("Design");
  await page.locator("#add-point").press("Enter");
  await page.locator(".agenda-response").fill(keyword);
  await page.locator(".agenda-response").press("Enter");
  const reply = page.locator("#saved-reply");
  await expect(reply).toHaveText(keyword);
  return (await reply.getAttribute("data-id"))!;
}

/**
 * Match a single repository-local result and select it entirely from the keyboard.
 * @param page - Active window.
 * @param keyword - Current committed text.
 * @param id - Previously captured reply identity.
 */
async function select(page: Page, keyword: string, id: string): Promise<void> {
  const box = page.locator("#search-query");
  await box.fill(keyword);
  const match = page.locator("#search-results button");
  await expect(match).toHaveAttribute("data-id", id);
  await expect(page.locator("#meetings button").first()).toBeHidden();
  await expect(page.locator("#topic-selector")).toBeHidden();
  await expect(page.locator("#new-meeting")).toBeVisible();
  await box.press("Escape");
  await expect(page.locator("#meetings button").first()).toBeVisible();
  await expect(page.locator("#topic-selector")).toBeVisible();
  await box.fill(keyword);
  await box.press("ArrowDown");
  await expect(match).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#reply-" + id)).toBeFocused();
  await expect(page.locator("#saved-reply")).toHaveText(keyword);
}

/**
 * Verify a completed search, distinct from an in-progress rebuild.
 * @param page - Active window.
 * @param keyword - Text absent from this repository's current revision.
 */
async function absent(page: Page, keyword: string): Promise<void> {
  await page.locator("#search-query").fill(keyword);
  await expect(page.locator("#search-message")).toContainText("No results");
  await expect(page.locator("#search-results button")).toHaveCount(0);
}

test("edit a reply from search and find it after restart without leaking another repository", async ({
  page,
}) => {
  console.log("Search workflow seed", seed);
  const profile = mkdtempSync(join(tmpdir(), "daymark-search-"));
  let host = worker(profile);
  const before = "Lavender " + seed;
  const after = "Änderung + " + seed;
  const separate = "Seaglass " + seed;
  try {
    await host.attach(page);
    const id = await capture(page, before);
    const peer = await page.context().newPage();
    await host.attach(peer, "other");
    const peerId = await capture(peer, separate);
    expect(peerId).not.toBe(id);
    await absent(peer, before);
    await absent(page, separate);
    await page.locator("#new-meeting").click();
    await select(page, before, id);
    await page.locator("#saved-reply").click();
    await page.locator("#reply-text-" + id).fill(after);
    await page.locator("#reply-text-" + id).press("Enter");
    await expect(page.locator("#saved-reply")).toHaveText(after);
    await absent(page, before);
    await absent(peer, after);
    await select(peer, separate, peerId);
    await host.stop(true);
    host = worker(profile);
    const restored = await page.context().newPage();
    await host.attach(restored);
    await restored.locator("#open").click();
    await absent(restored, before);
    await absent(restored, separate);
    await select(restored, after, id);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
