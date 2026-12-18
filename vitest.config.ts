/** @file Coverage includes unread modules so new files cannot escape measurement. */
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}", "native-ui/**/*.ts"],
      reporter: ["text", "json-summary", "lcov"],
      thresholds: { lines: 90, functions: 90, statements: 90, branches: 85, perFile: true },
    },
  },
});
