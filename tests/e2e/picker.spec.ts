/** @file Exercise the exact packaged picker and a separate long-translation build offline. */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const labels = ["Create repository", "Open repository", "Restore backup"];
const longLabels = [
  "Create a new repository on this computer",
  "Open an existing repository from a local file",
  "Restore backup",
];

/**
 * Count any attempt to leave the local asset directory, including failed network requests.
 * @param page - Offline page from a new context.
 * @param directory - Production or long-label fixture directory.
 * @returns Attempt log that stays active until the page closes.
 */
async function launch(page: Page, directory: string) {
  const local = pathToFileURL(resolve("dist", directory, "index.html"));
  const prefix = new URL(".", local).href;
  const attempts: string[] = [];
  page.on("request", (req) => {
    if (!req.url().startsWith(prefix)) attempts.push(new URL(req.url()).protocol);
  });
  page.on("websocket", () => attempts.push("socket"));
  page.on("pageerror", (error) => attempts.push(error.name));
  await page.goto(local.href);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator("#create")).toBeFocused();
  return attempts;
}

test("first launch and two reopens never require a service or create user data", async ({ page }) => {
  const attempts = await launch(page, "native");
  for (let run = 0; run < 3; run++) {
    if (run) await page.reload();
    await expect(page.getByRole("heading")).toHaveText("Choose a repository");
    await expect(page.locator("#mode")).toHaveText("Local only");
    await expect(page.getByRole("status")).toHaveText("File actions are unavailable in this preview.");
    await expect(page.getByRole("button")).toHaveCount(3);
    await expect(page.locator("form,input,a,li,article,dialog")).toHaveCount(0);
    for (const name of labels) {
      const action = page.getByRole("button", { name, exact: true });
      await expect(action).toBeDisabled();
      await expect(action).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("status")).toHaveText(/is unavailable in this preview/);
      if (name !== labels[2]) await page.keyboard.press("Tab");
    }
    for (const name of [labels[1], labels[0]]) {
      await page.keyboard.press("Shift+Tab");
      await expect(page.getByRole("button", { name, exact: true })).toBeFocused();
    }
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  }
  await page.close();
  console.log("Picker requests outside the asset directory through close", attempts.length);
  expect(attempts).toEqual([]);
});

for (const directory of ["native", "native-long"]) {
  test(directory + " keeps the first choice and status in view at 200% text size", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    const attempts = await launch(page, directory);
    const driver = readFileSync("tests/support/smoke-ready.js", "utf8");
    await page.evaluate(driver);
    await expect(page).toHaveTitle("DAYMARK_READY");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const names = directory === "native" ? labels : longLabels;
    await expect(page.getByRole("status")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: names[0] })).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#restore-label")).toHaveAttribute("lang", "en");
    for (const name of names) {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator("#create").evaluate((el) => el.remove());
    await page.evaluate(driver);
    await expect(page).toHaveTitle("DAYMARK_FAILED");
    await page.close();
    expect(attempts).toEqual([]);
  });
}
