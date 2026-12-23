/** @file Follow the keyboard path through a trial and an offline process restart. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

/**
 * Verify that the optional generator adds no prepackaged files to the production bundle.
 * @param sample - Generated runtime-only title.
 */
function checkAssets(sample: string): void {
  const dir = join("dist", "native");
  expect(readdirSync(dir).sort()).toEqual([
    "OFL.txt",
    "coast.svg",
    "daymark-latin.woff2",
    "index.html",
    "picker.css",
    "picker.js",
    "serif-OFL.txt",
    "serif-italic.woff2",
    "serif-regular.woff2",
    "serif-semibold.woff2",
  ]);
  for (const file of ["picker.js", "index.html"])
    expect(readFileSync(join(dir, file), "utf8").includes(sample)).toBe(false);
}

/**
 * Use keyboard activation only. Cancellation drops the host preview before the next request.
 * @param page - Active workspace with a synthetic original.
 */
async function reveal(page: Page): Promise<void> {
  await page.locator("#file-options").press("Enter");
  const version = page.locator("#version");
  for (let i = 0; i < 6; i++) await version.press("Enter");
  await expect(page.locator("#trial-preview")).toHaveCount(0);
  await version.press("Space");
  await expect(page.locator("#trial-preview")).toBeFocused();
  await expect(version).toBeHidden();
  await page.locator("#trial-preview").press("Enter");
  await expect(page.locator("#trial-cancel")).toBeFocused();
  await expect(page.locator("#trial-confirm")).toBeDisabled();
  const first = await page.locator("#trial-recipe").textContent();
  await page.keyboard.press("Escape");
  await expect(page.locator("#trials dialog")).toHaveCount(0);
  await page.locator("#trial-preview").press("Enter");
  await expect(page.locator("#trial-cancel")).toBeFocused();
  await expect(page.locator("#trial-recipe")).not.toHaveText(first!);
}

/**
 * Save an ordinary edit in a local repository.
 * @param page - Active offline workspace.
 * @param title - Unique synthetic topic label.
 * @param revision - Resulting commit.
 */
async function add(page: Page, title: string, revision: number): Promise<void> {
  await page.locator("#topic").waitFor({ state: "attached" });
  if (await page.locator("#topic").isHidden()) await page.locator("#topic-new").click();
  await page.locator("#topic").fill(title);
  await page.locator("#add-topic").click();
  await expect(page.locator("#revision")).toHaveText("Revision " + revision);
}

test("keyboard preview, cancellation, trial edit, offline restart and safe return", async ({
  page,
  context,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-trial-"));
  const source = join(profile, "primary.daymark");
  const folder = join(profile, "trials");
  const destination = join(profile, "destination");
  const sample = "Review " + (process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8));
  checkAssets(sample);
  let external = 0;
  context.on("request", (request) => {
    if (/^https?:/i.test(request.url())) external++;
  });
  context.on("page", (document) =>
    document.on("websocket", () => {
      external++;
    }),
  );
  page.on("websocket", () => {
    external++;
  });
  let host = worker(profile);
  try {
    await host.attach(page);
    await page.locator("#create").click();
    await add(page, sample, 1);
    const original = await page.locator("#file-name").getAttribute("data-id");
    const before = readFileSync(source);
    expect(readdirSync(destination)).toEqual([]);
    await reveal(page);
    expect(readFileSync(source).equals(before)).toBe(true);
    expect(readdirSync(profile)).not.toContain("trials");
    await page.locator("#trial-ack").press("Space");
    await page.locator("#trial-confirm").press("Enter");
    await expect(page.locator("#trial-return")).toBeVisible();
    await expect(page.locator("#schedules-open")).toBeHidden();
    const trial = await page.locator("#file-name").getAttribute("data-id");
    expect(trial).not.toBe(original);
    await add(page, sample + " edited", 3);
    const files = readdirSync(folder);
    expect(files.filter((file) => file.endsWith(".daymark-backup"))).toHaveLength(1);
    const copies = files.filter((file) => file.endsWith(".daymark"));
    expect(copies).toHaveLength(1);
    await page.locator("#close").click();
    await expect(page.locator("#open")).toBeVisible();
    await host.stop();
    writeFileSync(join(profile, "open-trial"), copies[0]);
    host = worker(profile);
    const next = await context.newPage();
    await host.attach(next);
    await next.locator("#open").click();
    await expect(next.locator("#file-name")).toHaveAttribute("data-id", trial!);
    await expect(next.locator("#revision")).toHaveText("Revision 3");
    await next.locator("#trial-return").press("Enter");
    await expect(next.locator("#trial-heading")).toContainText("changes you saved");
    await expect(next.locator("#trial-cancel")).toBeFocused();
    await next.locator("#trial-keep").press("Enter");
    await expect(next.locator("#file-name")).toHaveAttribute("data-id", original!);
    await expect(next.locator("#revision")).toHaveText("Revision 1");
    await expect(next.locator("#trial-preview")).toHaveCount(0);
    expect(readFileSync(source).equals(before)).toBe(true);
    expect(readdirSync(destination)).toEqual([]);
    expect(readdirSync(folder)).toContain(copies[0]);
    expect(external).toBe(0);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
