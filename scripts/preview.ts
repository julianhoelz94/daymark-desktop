/** @file Open an empty offline scratch window with the same commands as the E2E suite. */
import { chromium, webkit } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { dispatch } from "../src/controllers/actions.ts";
import type { Request } from "../src/entities/action.ts";
import { LocalStore } from "../src/prototype/sqlite.ts";

const engine = process.env.DAYMARK_BROWSER === "webkit" ? webkit : chromium;
const edge = !process.env.DAYMARK_BROWSER && process.platform === "win32";
const verifyOnly = process.argv.includes("--verify");
const browser = await engine.launch({ headless: verifyOnly, channel: edge ? "msedge" : undefined });
const store = new LocalStore(":memory:");
try {
  const page = await browser.newPage({ offline: true });
  await page.exposeFunction("daymark", (request: Request) => dispatch(store, request));
  await page.goto(pathToFileURL(resolve("tests/e2e/workspace.html")).href);
  await page.getByText("0 saved", { exact: true }).waitFor();
  if (!verifyOnly) await page.waitForEvent("close", { timeout: 0 });
} finally {
  store.close();
  await browser.close();
}
