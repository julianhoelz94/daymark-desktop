/** @file Rehearse a generated folder import with two offline copies and a third destination. */
import { test, expect, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);

/** Generate an entirely independent tree and registry.
 * @param root - Empty temporary directory.
 * @param store - Active fixture adapter.
 * @returns Stable meeting identity for this test.
 */
function generate(root: string, store: string): string {
  const meeting = randomUUID();
  const folder = join(root, "Daymark", "Studio");
  const config = join(root, ".obsidian", "plugins", "daymark");
  for (const dir of [folder, config, join(root, "Daymark", "Archive")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(config, "data.json"),
    JSON.stringify({
      taskStore: store,
      links: [{ kind: "action", task: "Daymark/Studio/Tasks.md#^job", meeting, point: "q", reply: "r" }],
    }),
  );
  writeFileSync(
    join(folder, "Review.md"),
    "---\nid: " + meeting + "\n---\n# Review " + seed + "\n? Cover ^q\n> Harbour ^r\n",
  );
  const task = "- [ ] Design " + seed + " ^job";
  writeFileSync(join(root, "Daymark", "Archive", "Old.md"), task);
  writeFileSync(join(folder, "Tasks.md"), task);
  if (store === "sqlite") {
    const db = new DatabaseSync(join(root, "Daymark", "tasks.sqlite"));
    db.exec("CREATE TABLE tasks(path,block,title,status,due,planned,parent)");
    db.prepare("INSERT INTO tasks VALUES('Daymark/Studio/Tasks.md','job',?,'todo',NULL,NULL,NULL)").run(
      "SQL " + seed,
    );
    db.close();
  }
  return meeting;
}

/** Detect any changed source bytes, names or extra files independently of Daymark.
 * @param root - Synthetic folder tree.
 * @returns Stable source digest.
 */
function digest(root: string): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" }).sort()) {
    hash.update(name);
    if (statSync(join(root, name)).isFile()) hash.update(readFileSync(join(root, name)));
  }
  return hash.digest("hex");
}

/** Reach a file-level action via the real menu.
 * @param page - Writable workspace.
 * @param mode - Import operation.
 */
async function preview(page: Page, mode = "inspect"): Promise<void> {
  await page.locator("#file-options").click();
  await page.locator("#migrate-open").click();
  await page.locator("#migrate-" + mode).click();
  await expect(page.locator("#migrate-approve")).toBeDisabled();
}

/** Approve reviewed omissions before file publication.
 * @param page - Active review.
 */
async function approve(page: Page): Promise<void> {
  await page.locator("#migrate-omissions").check();
  await page.locator("#migrate-consent").check();
  await page.locator("#migrate-approve").click();
  await expect(page.locator(".migrate-result")).toBeVisible();
  await page.keyboard.press("Escape");
}

/** Open only the chosen new file. No native state can automatically replace the old one.
 * @param page - Current workspace.
 * @param profile - Isolated worker directory.
 * @param file - Fixed worker choice.
 */
async function switchFile(page: Page, profile: string, file: string): Promise<void> {
  await page.locator("#close").click();
  await expect(page.locator("#open")).toBeVisible();
  writeFileSync(join(profile, "open-trial"), file);
  await page.locator("#open").click();
  await expect(page.locator("#meeting-name")).toBeVisible();
}

/** Compare two independent scans and cancel a revised mapping without publishing.
 * @param page - Workbench.
 * @param root - Generated source folder.
 */
async function repeated(page: Page, root: string): Promise<void> {
  const first = digest(root);
  await preview(page);
  const info = page.locator("dialog.migrate");
  const text = await info.textContent();
  await info.locator("summary").last().click();
  await info.locator("details input").fill("Revised " + seed);
  await page.locator("#migrate-update").click();
  await expect(info.locator("strong").first()).toHaveText("Revised " + seed);
  await page.locator("#migrate-defer").click();
  await preview(page);
  expect(await info.textContent()).toBe(text);
  expect(digest(root)).toBe(first);
}

/** Change both copies and defer once before resolving the conflict.
 * @param page - Imported pilot.
 * @param profile - Synthetic workspace.
 * @param root - Generated source folder.
 */
async function cutover(page: Page, profile: string, root: string): Promise<void> {
  await page.locator("#meeting-name").click();
  await page.locator("#rename").fill("Pilot " + seed);
  await page.locator("#rename").press("Enter");
  await expect(page.locator("#meeting-name")).toHaveText("Pilot " + seed);
  const file = join(root, "Daymark", "Studio", "Review.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("Review ", "New ") + "Updated note");
  const before = digest(root);
  await preview(page, "compare");
  await page.keyboard.press("Escape");
  await preview(page, "compare");
  await page.locator(".migrate-change select").selectOption("pilot");
  await approve(page);
  expect(digest(root)).toBe(before);
  await switchFile(page, profile, "final.daymark");
  await expect(page.locator("#meeting-name")).toHaveText("Pilot " + seed);
  await expect(page.locator("#note-body")).toHaveText("Updated note");
  await page.locator('[id^="agenda-action-"]').click();
  await expect(page.locator("#action-name")).toHaveText("Design " + seed);
  await page.locator("#source-reply").click();
  await expect(page.locator(".agenda-answer")).toContainText("Harbour");
  await switchFile(page, profile, "pilot.daymark");
  await expect(page.locator("#meeting-name")).toHaveText("Pilot " + seed);
  await expect(page.locator("#note-body")).not.toHaveText("Updated note");
}

for (const store of ["markdown", "sqlite"]) {
  test("preview twice then import offline from " + store, async ({ page, context }) => {
    const profile = mkdtempSync(join(tmpdir(), "daymark-migrate-"));
    const root = join(profile, "legacy");
    const id = generate(root, store);
    const host = worker(profile);
    let contacts = 0;
    context.on("request", (r) => {
      if (/^https?:/.test(r.url())) contacts++;
    });
    page.on("websocket", () => {
      contacts++;
    });
    try {
      await host.attach(page);
      await page.locator("#create").click();
      await repeated(page, root);
      await approve(page);
      await switchFile(page, profile, "pilot.daymark");
      await expect(page.locator("#meeting-name")).toHaveAttribute("data-id", id);
      if (store === "markdown") await cutover(page, profile, root);
      else await expect(page.locator('[id^="agenda-action-"]')).toContainText("SQL " + seed);
      expect(contacts).toBe(0);
    } finally {
      await host.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });
}
