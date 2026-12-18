/**
 * @file Measure cognitive complexity for each maintained file and function. Exit with a failure if
 * either limit is exceeded.
 */

import { readFileSync, readdirSync } from "node:fs";
import { Linter } from "eslint";
import parser from "@typescript-eslint/parser";
import sonarjs from "eslint-plugin-sonarjs";

const limits = { function: 15, file: 80 };
const linter = new Linter();
const rule = sonarjs.rules["cognitive-complexity"];
const config = {
  files: ["**/*.{ts,tsx,js,jsx,cjs,mjs}"],
  languageOptions: { parser },
  rules: { "daymark/functions": ["error", 0] },
  linterOptions: { noInlineConfig: true },
};

/**
 * Ask SonarJS for both its file metric and each function score, including nested callbacks.
 *
 * @param {string} file - Repository-relative source path for ESLint.
 * @returns {{file: string, total: number, max: number, high: Array<{line: number, score: number}>}} File
 *   score, highest function score and functions above the limit.
 * @throws {Error} If linting fails or SonarJS omits a usable score.
 */
function measure(file) {
  const source = readFileSync(file, "utf8");
  const metricsSink = {};
  // SonarJS 4 publishes the file total through a mutable sink. Give each rule run its own.
  const functions = {
    meta: rule.meta,
    create: (context) =>
      rule.create(
        Object.create(context, {
          settings: { value: { sonarInternal: { metricsSink } } },
        }),
      ),
  };
  const plugins = { daymark: { rules: { functions } } };
  const reports = linter.verify(source, { ...config, plugins }, { filename: file });
  const problems = reports.filter(
    (item) => !["fileComplexity", "refactorFunction"].includes(item.messageId),
  );
  if (problems.length) throw Error(file + " " + JSON.stringify(problems));
  const total = metricsSink.cognitiveComplexity;
  const scores = reports
    .filter((r) => r.messageId === "refactorFunction")
    .map((r) => ({
      line: r.line,
      score: Number(r.message.match(/from (\d+) to/)?.[1]),
    }));
  if (!Number.isFinite(total) || scores.some((r) => !Number.isFinite(r.score)))
    throw Error("Missing SonarJS score in " + file);
  const max = Math.max(0, ...scores.map((s) => s.score));
  return { file, total, max, high: scores.filter((s) => s.score > limits.function) };
}

/**
 * Scan maintained source and tests only. Bundles and dependency code are generated.
 *
 * @param {string} dir - Directory to scan relative to the project root.
 * @returns {string[]} Paths to JavaScript and TypeScript files with forward slashes.
 */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((p) => /\.(tsx?|jsx?|mjs|cjs)$/.test(p))
    .map((p) => dir + "/" + p.replaceAll("\\", "/"));
}

const results = ["src", "native-ui", "scripts", "tests", "server/src", "server/tests"]
  .flatMap(filesUnder)
  .concat(readdirSync(".").filter((file) => file.endsWith(".config.ts")))
  .map(measure);
for (const { file, total, max, high } of results) {
  console.log(
    file + "  file " + total + "  max " + max,
    high.map((h) => "L" + h.line + "=" + h.score).join(" "),
  );
  if (total > limits.file || high.length) process.exitCode = 1;
}
/**
 * Find the largest recorded score across the scanned files.
 *
 * @param {string} key - Metric name, either `max` or `total`.
 * @returns {number} Highest function or file score.
 */
const highest = (key) => Math.max(...results.map((result) => result[key]));
console.log(
  "Checked " +
    results.length +
    " files. Highest function score " +
    highest("max") +
    "/" +
    limits.function +
    ", highest file score " +
    highest("total") +
    "/" +
    limits.file +
    ".",
);
