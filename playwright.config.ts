/** @file Run locally with Edge on Windows or a Playwright-managed browser. */
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  retries: 0,
  use: {
    offline: true,
    headless: true,
    browserName: process.env.DAYMARK_BROWSER === "webkit" ? "webkit" : "chromium",
    channel: !process.env.DAYMARK_BROWSER && process.platform === "win32" ? "msedge" : undefined,
  },
});
