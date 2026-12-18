/** @file Exercise missed schedules and clean-profile recovery against the real Rust host. */
import { expect, test, type Page } from "@playwright/test";
import { randomInt } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "../support/native-flow-storage.js";
import { worker } from "./worker";

/**
 * Save real edits with a generated PNG. The app creates its default local schedule automatically.
 * @param page - Offline window attached to an empty workspace.
 * @param source - Generated data with independently calculated resource hash.
 */
async function save(page: Page, source: ReturnType<typeof fixture>) {
  await page.locator("#create").click();
  await page.locator("#topic").fill(source.topic);
  await page.keyboard.press("Enter");
  await page.locator("#meeting").fill(source.meeting);
  await page.locator("#meeting").press("Enter");
  await page.locator("#add-point").fill(source.point);
  await page.locator("#add-point").press("Enter");
  await page.locator(".agenda-response").fill(source.reply);
  await page.locator(".agenda-response").press("Enter");
  await page.locator('[id^="link-reply-"]').click();
  await page.locator("#task").fill(source.task);
  await page.locator("#task").evaluate((input, base64) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    data.items.add(new File([bytes], "synthetic.png", { type: "image/png" }));
    input.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, source.image);
  await expect(page.locator("#image-pending")).toBeVisible();
  await page.locator("#save-action").click();
  await expect(page.locator("#image-hash")).toHaveText(source.hash);
  await expect(page.locator("#revision")).toHaveText("Revision 5");
  await page.locator("#file-options").click();
  await page.locator("#schedules-open").click();
  await expect(page.locator("#schedules")).toContainText("No verified backup yet");
  await page.locator("#schedules").getByRole("button", { name: "Add destination" }).click();
  await expect(page.locator("#schedules section")).toHaveCount(2);
}

/**
 * Advance only the disposable scheduler's deadline between app sessions.
 * @param profile - Isolated source folder.
 */
function miss(profile: string) {
  const settings = join(profile, "settings");
  const file = join(settings, readdirSync(settings)[0], "schedule.json");
  const targets = JSON.parse(readFileSync(file, "utf8"));
  targets[0].next = Date.now() - 3 * 86_400_000;
  writeFileSync(file, JSON.stringify(targets));
}

test("reopening catches up once and restores the saved revision and PNG on a clean device", async ({
  page,
}) => {
  const seed = Number(process.env.DAYMARK_SCHEDULE_SEED ?? randomInt(1, 0x100000000));
  console.log("Schedule seed", seed);
  const source = fixture(seed);
  const profile = mkdtempSync(join(tmpdir(), "daymark-original-"));
  const clean = mkdtempSync(join(tmpdir(), "daymark-recovery-"));
  let host = worker(profile);
  try {
    await host.attach(page);
    await save(page, source);
    await host.stop();
    miss(profile);
    host = worker(profile);
    const reopened = await page.context().newPage();
    await host.attach(reopened);
    await reopened.locator("#open").click();
    await reopened.locator("#file-options").click();
    await reopened.locator("#schedules-open").click();
    const panel = reopened.locator("#schedules");
    await expect(panel.locator("section")).toHaveCount(2);
    await expect(panel.locator("section").first()).toContainText("Revision 5");
    await expect(panel.locator("section").last()).toContainText("Revision 5");
    const folder = join(profile, "destination");
    const files = readdirSync(folder).filter((name) => name.endsWith(".daymark-backup"));
    expect(files).toHaveLength(1);
    copyFileSync(join(folder, files[0]), join(clean, "transfer.daymark-backup"));
    await host.stop();
    host = worker(clean);
    const restore = await page.context().newPage();
    await host.attach(restore);
    await restore.locator("#restore").click();
    await expect(restore.locator("#review")).toBeVisible();
    await restore.locator("#save-copy").click();
    await expect(restore.locator("#review")).toBeHidden();
    await expect(restore.locator("#revision")).toHaveText("Revision 5");
    const task = restore.locator("#actions button");
    if (await task.isHidden()) await restore.locator("#tasks-open").click();
    await task.click();
    await expect(restore.locator("#image-hash")).toHaveText(source.hash);
    await restore.locator("#file-options").click();
    await restore.locator("#schedules-open").click();
    await expect(restore.locator("#schedules section")).toHaveCount(1);
  } finally {
    await host.stop();
    for (const dir of [profile, clean]) rmSync(dir, { recursive: true, force: true });
  }
});
