/** @file Exercise the exact packaged picker and a separate long-translation build offline. */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// WebKit on macOS uses Option-Tab to navigate all controls under default system settings.
const nextControl =
  process.platform === "darwin" && process.env.DAYMARK_BROWSER === "webkit" ? "Alt+Tab" : "Tab";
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
    await expect(page.getByRole("status")).toHaveText("Keep your meetings and tasks in one local file.");
    await expect(page.getByRole("button")).toHaveCount(6);
    for (const choice of ["Create protected file", "Open protected file", "Check a closed file…"])
      await expect(page.getByRole("button", { name: choice, exact: true })).toBeEnabled();
    await expect(page.locator("form,input,a,li,article,dialog")).toHaveCount(0);
    for (const name of labels) {
      const action = page.getByRole("button", { name, exact: true });
      await expect(action).toBeEnabled();
      await expect(action).toBeFocused();
      if (name !== labels[2]) await page.keyboard.press(nextControl);
    }
    for (const name of [labels[1], labels[0]]) {
      await page.keyboard.press("Shift+" + nextControl);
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

test("keyboard users can launch a calendar and retain an invalid German date for correction", async ({
  page,
}) => {
  const attempts = await launch(page, "native");
  await page.evaluate(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async () => ({
          repositoryId: "example",
          fileName: "Example.daymark",
          writable: true,
          revision: 1,
          schemaVersion: 2,
          topicIds: ["topic"],
          topics: [{ id: "topic", title: "Studio" }],
          meetings: [],
          points: [],
          replies: [],
          tasks: [],
          links: [],
          occurrences: [],
        }),
      },
    });
  });
  await page.locator("#open").click();
  await page.locator("#new-task").click();
  await page.keyboard.insertText("Inspect studio");
  await page.keyboard.press(nextControl);
  await expect(page.locator("#plan")).toBeFocused();
  await page.keyboard.insertText("02.01.2032");
  await page.keyboard.press(nextControl);
  const button = page.getByRole("button", { name: "Plan for · Open calendar" });
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.locator("#plan + button + input")).toHaveValue("2032-01-02");
  await page.locator("#deadline").fill("31.02.2032");
  await page.locator("#save-action").click();
  await expect(page.getByRole("status")).toContainText("DD.MM.YYYY");
  await expect(page.locator("#plan")).toHaveValue("02.01.2032");
  await expect(page.locator("#deadline")).toHaveValue("31.02.2032");
  await expect(page.locator("#task")).toHaveValue("Inspect studio");
  await page.close();
  expect(attempts).toEqual([]);
});

test("native zoom relabels the mounted picker without opening a second session", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.addInitScript({ path: "tests/support/native-flow-network.js" });
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async () => {
          performance.mark("startup-invoke");
          return null;
        },
      },
    });
  });
  const attempts = await launch(page, "native");
  const translation = readFileSync("dist/native-long/picker.js", "utf8");
  const check = readFileSync("tests/support/smoke-ready.js", "utf8");
  await page.evaluate(translation + "\n;" + check);
  expect(await page.title()).toBe("DAYMARK_READY");
  await expect(page.locator("#picker button:enabled")).toHaveCount(6);
  await expect(page.locator("#restore-label")).toHaveAttribute("lang", "en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-XA");
  await expect(page.locator("#create")).toBeFocused();
  expect(await page.evaluate(() => performance.getEntriesByName("startup-invoke").length)).toBe(1);
  expect(attempts).toEqual([]);
});
