/** @file Exercise the compiled UI, real command handlers and SQLite with the network disabled. */
import { test, expect, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { copyFileSync } from "node:fs";
import { LocalStore } from "../../src/prototype/sqlite";
import { dispatch } from "../../src/controllers/actions";
import type { Request } from "../../src/entities/action";
import { newSeed, fixtureFactory } from "../support/fixtures";

/**
 * Bind a window to the real SQLite adapter. Playwright supplies only the transport.
 * @param page - New offline browser page.
 * @param store - Isolated database for this run.
 * @returns A promise that resolves after initial load.
 */
async function open(page: Page, store: LocalStore): Promise<void> {
  await page.exposeFunction("daymark", (request: Request) => dispatch(store, request));
  await page.goto(pathToFileURL(resolve("tests/e2e/workspace.html")).href);
  await expect(page.getByRole("button")).toBeEnabled();
}

test("capture, replan and reopen a snapshot offline in a fresh profile", async ({
  page,
  browser,
}, info) => {
  const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
  console.log("DAYMARK_SEED=" + seed);
  const draft = { ...fixtureFactory(seed)(), planned: "2032-01-02", due: "2032-01-07" };
  const store = new LocalStore(info.outputPath("initial.db"));
  const backup = info.outputPath("backup.db");
  const destination = info.outputPath("restored.db");
  try {
    await open(page, store);
    await expect(page.locator("article")).toHaveCount(0);
    await page.getByLabel("Meeting", { exact: true }).fill(draft.meeting);
    await page.getByLabel("Reply").fill(draft.reply);
    await page.getByLabel("Task", { exact: true }).fill(draft.task);
    await page.getByLabel("Plan", { exact: true }).fill(draft.planned);
    await page.getByLabel("Due").fill(draft.due);
    await page.getByRole("button", { name: "Save action" }).press("Enter");
    await expect(page.getByText(draft.task)).toBeVisible();
    const [start] = store.list();
    await page.getByLabel("Move to").fill("2032-01-05");
    // Text-based date controls commit their change when focus leaves the field.
    await page.keyboard.press("Tab");
    await expect.poll(() => store.list()).toEqual([{ ...start, planned: "2032-01-05" }]);
    store.snapshot(backup);
    copyFileSync(backup, destination);
    const fresh = await browser.newContext({ offline: true });
    const restored = new LocalStore(destination);
    try {
      const other = await fresh.newPage();
      await open(other, restored);
      await expect(other.getByLabel("Move to")).toHaveValue("2032-01-05");
      await expect(other.getByText("Due 07.01.2032")).toBeVisible();
      await other.getByText(draft.meeting).click();
      await expect(other.locator("article p")).toHaveText(draft.reply);
      expect(restored.list()).toEqual([{ ...start, planned: "2032-01-05" }]);
    } finally {
      restored.close();
      await fresh.close();
    }
  } finally {
    store.close();
  }
});
