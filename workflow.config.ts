/** @file Offline browser workflow backed by the compiled Rust service in a test process. */
import settings from "./playwright.config";
import { defineConfig } from "@playwright/test";
export default defineConfig({
  ...settings,
  testDir: "tests/workflow",
  workers: 1,
  timeout: 90000,
  outputDir: "dist/workflow-results",
});
