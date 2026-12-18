/** @file Keep the disposable browser experiment and native picker in separate output trees. */
import { build } from "esbuild";
import { readFileSync, appendFileSync, copyFileSync, mkdirSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

const assets = ["index.html", "picker.css", "daymark-latin.woff2", "OFL.txt", "coast.svg"];

/**
 * Build a self-contained picker. Reject stale or unexpected files before Tauri embeds the folder.
 * @param {string} entry - Production entry point or long-language fixture.
 * @param {string} folder - Directory for just this variant.
 */
async function picker(entry, folder) {
  mkdirSync(folder, { recursive: true });
  const expected = [...assets, "picker.js"];
  for (const file of readdirSync(folder, { withFileTypes: true })) {
    assert(file.isFile() && expected.includes(file.name), "Unexpected file in " + folder);
  }
  for (const file of assets) copyFileSync("native-ui/" + file, folder + "/" + file);
  for (const name of ["agenda", "week", "trial", "search", "tabs", "schedule"]) {
    appendFileSync(folder + "/picker.css", "\n" + readFileSync("native-ui/" + name + ".css", "utf8"));
  }
  await build({ entryPoints: [entry], bundle: true, outfile: folder + "/picker.js" });
}

await build({ entryPoints: ["src/ui/index.ts"], bundle: true, outfile: "dist/board.js" });
await picker("native-ui/index.ts", "dist/native");
if (process.argv.includes("--fixtures"))
  await picker("tests/support/long-picker.ts", "dist/native-long");
