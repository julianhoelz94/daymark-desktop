/** @file Regenerate the desktop operation names and fail closed on missing or stale output. */
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const input = JSON.parse(readFileSync("native-core/operations.json", "utf8"));
assert.ok(Array.isArray(input) && input.length && new Set(input).size === input.length);
assert.ok(input.every((name) => typeof name === "string" && /^[a-z][a-zA-Z]*$/.test(name)));
const path = "native-ui/operations.ts";
const expected = [
  "/** @file Generated from native-core/operations.json by scripts/operations.mjs. */",
  "/** Desktop operations understood by the native host. */",
  "export const operations = [",
  ...input.map((name) => '  "' + name + '",'),
  "] as const;",
  "",
].join("\n");
if (process.argv.includes("--check"))
  assert.equal(readFileSync(path, "utf8"), expected, "Regenerate with node scripts/operations.mjs");
else writeFileSync(path, expected);
