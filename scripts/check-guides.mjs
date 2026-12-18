/** @file Fail on broken internal documentation links and missing user guide structure. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";

/**
 * Verify a local link including a simple GitHub heading fragment if present.
 * @param {string} source - Markdown document that contains the link.
 * @param {string} target - Relative link or external URL.
 */
function checkLink(source, target) {
  if (/^https:\/\//.test(target)) return;
  const [path, fragment] = target.split("#");
  const file = path ? resolve(dirname(source), path) : source;
  assert(existsSync(file), source + " missing " + target);
  if (!fragment) return;
  const headings = readFileSync(file, "utf8").matchAll(/^#+ (.+)$/gm);
  const ids = Array.from(headings, (m) =>
    m[1]
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, "")
      .replaceAll(" ", "-"),
  );
  assert(ids.includes(fragment), source + " missing section " + target);
}

/**
 * Keep each guide short with a goal, steps and expected result in that order.
 * @param {string} text - Full guide contents.
 * @param {string} file - Document for error messages.
 */
function checkGuide(text, file) {
  assert(
    /^# .+\n\n[^#\n].+\n\n## Steps\n\n1\. [\s\S]+\n## Result\n\n\S/.test(text),
    file + " needs an outcome, steps and result",
  );
  assert(text.trim().split(/\s+/).length <= 300, file + " should cover one task in 300 words or fewer");
}

const docs = readdirSync("docs", { recursive: true })
  .map((path) => "docs/" + path.replaceAll("\\", "/"))
  .filter((file) => file.endsWith(".md"));
assert(
  docs.some((file) => file.startsWith("docs/user/")),
  "No user guide found",
);
const files = ["README.md", "CONTRIBUTING.md", "AGENTS.md", ...docs];
for (const file of files) {
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) checkLink(file, match[1]);
  if (file.startsWith("docs/user/")) checkGuide(text, file);
}
console.log("Checked " + files.length + " documents.");
