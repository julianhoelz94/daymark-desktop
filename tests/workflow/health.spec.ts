/** @file Offline synthetic peer edit, selective cleanup and disconnected point recovery. */
import { expect, test, type Page } from "@playwright/test";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const independent = "Unrelated work " + seed;

/** Wait for the host to release the workspace after a verified file operation.
 * @param page - Window owning the current operation.
 */
async function settled(page: Page): Promise<void> {
  await page.locator("main:not([inert])").waitFor({ state: "visible" });
}

/** A closed dialog can remain in the DOM until the browser delivers its close event.
 * @param page - Active workspace.
 * @param name - Accessible name of the review requested by this operation.
 * @returns The only open health review in the workspace.
 */
async function review(page: Page, name: string) {
  const active = page.locator("dialog.health[open]");
  await expect(active).toHaveAccessibleName(name);
  return active;
}

/** Follow a fresh unchecked decision with keyboard consent.
 * @param page - Reviewed dialog.
 */
async function confirm(page: Page): Promise<void> {
  const active = page.locator("dialog.health[open]");
  await expect(active.locator("#health-confirm")).toBeDisabled();
  await active.locator("#health-ack").check();
  await active.locator("#health-confirm").click();
  await settled(page);
}

/** Create a real protected batch and leave no writable owner while copying.
 * @param page - Original profile.
 */
async function generate(page: Page): Promise<void> {
  await page.locator("#create").click();
  await page.locator("#file-options").click();
  for (let i = 0; i < 7; i++) await page.locator("#version").press("Enter");
  await expect(page.locator("#trial-preview")).toBeVisible();
  await page.locator("#health-current").click();
  const proposal = await review(page, "Add test data to this repository?");
  await expect(proposal).toContainText("Remote backups off");
  await confirm(page);
  await expect(page.locator("#revision")).toHaveText("Revision 1");
  await page.locator("#close").click();
  await expect(page.locator("#open")).toBeVisible();
}

/** Edit exactly one original task from a second synthetic installation.
 * @param page - Original page retained by the first worker.
 * @param profile - Isolated original workspace directory.
 * @returns Reply identity before the selective removal.
 */
async function peerEdit(page: Page, profile: string): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "daymark-peer-"));
  const peer = worker(folder);
  const second = await page.context().newPage();
  try {
    copyFileSync(join(profile, "primary.daymark"), join(folder, "primary.daymark"));
    await peer.attach(second);
    await second.locator("#open").click();
    await settled(second);
    await expect(second.locator("#saved-reply")).toBeVisible();
    const id = await second.locator("#saved-reply").getAttribute("data-id");
    await second.locator("#linked-actions button").click();
    await second.locator("#week-status").selectOption("waiting");
    await expect(second.locator("#revision")).toHaveText("Revision 2");
    await second.locator("#close").click();
    await expect(second.locator("#open")).toBeVisible();
    copyFileSync(join(folder, "primary.daymark"), join(profile, "peer.daymark"));
    return id!;
  } finally {
    await second.close();
    await peer.stop();
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Deliver the peer's committed groups through the same reconciliation service as the providers.
 * @param page - Original profile.
 */
async function receive(page: Page): Promise<void> {
  await page.locator("#open").click();
  await settled(page);
  await expect(page.locator("#revision")).toHaveText("Revision 1");
  const result = await page.evaluate(async () => {
    const host = window as unknown as {
      requestFromWindow: (request: object) => Promise<{ data: { received: number; conflicts: number } }>;
    };
    return host.requestFromWindow({ kind: "testExchange" });
  });
  expect(result.data).toMatchObject({ received: 1, conflicts: 0 });
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.locator("#revision")).toHaveText("Revision 2");
  if (await page.locator("#topic").isHidden()) await page.locator("#topic-new").click();
  await page.locator("#topic").fill(independent);
  await page.locator("#topic").press("Enter");
  await expect(page.locator("#revision")).toHaveText("Revision 3");
}

/** After restart, check the exact pre-batch image and keep independently edited records.
 * @param page - Original profile after abrupt shutdown.
 */
async function prune(page: Page): Promise<void> {
  await page.locator("#open").click();
  await page.locator("#file-options").click();
  await page.locator("#schedules-open").click();
  await page.locator("#health-batches").click();
  await page.getByRole("button", { name: "Review full recovery" }).click();
  await settled(page);
  const full = await review(page, "Recover to a separate file");
  await expect(full).toContainText("Revision 0 compared with current revision 3");
  await page.keyboard.press("Escape");
  await page.locator("#health-batches").click();
  await page.getByRole("button", { name: "Review selective removal" }).click();
  await settled(page);
  const removal = await review(page, "Review generated records");
  await expect(removal).toContainText("Keep ·");
  await expect(removal).toContainText("Remove ·");
  await confirm(page);
  await expect(page.locator("#revision")).toHaveText("Revision 4");
  await expect(page.locator("#topics")).toContainText(independent);
  await page.locator("#topics").selectOption("*");
  await expect(page.locator("#meetings button")).toHaveCount(0);
  await expect(page.locator("#actions button")).toHaveCount(1);
  if (await page.locator("#actions button").isHidden()) await page.locator("#tasks-open").click();
  await page.locator("#actions button").click();
  await expect(page.locator("#week-status")).toHaveValue("waiting");
}

/** Open an exact earlier revision in a new disconnected repository, never replacing either version.
 * @param page - Active live file.
 * @param host - Native worker holding the original owner.
 * @param id - Stable reply identity before deletion.
 */
async function recover(page: Page, host: ReturnType<typeof worker>, id: string): Promise<void> {
  await page.locator("#file-options").click();
  await page.locator("#health-open").click();
  await page.locator("#health-revision").fill("3");
  await page.locator("#health-compare").click();
  await settled(page);
  const point = await review(page, "Recover to a separate file");
  await expect(point).toContainText("meeting task");
  await confirm(page);
  await expect(page.locator("#status")).toContainText("Recovered revision 3");
  const restored = await page.context().newPage();
  await host.attach(restored, "recovered");
  await restored.locator("#open").click();
  await settled(restored);
  await expect(restored.locator("#revision")).toHaveText("Revision 3");
  await expect(restored.locator("#saved-reply")).toHaveAttribute("data-id", id);
  await restored.locator("#linked-actions button").click();
  await expect(restored.locator("#week-status")).toHaveValue("waiting");
  await restored.locator("#source-reply").click();
  await expect(restored.locator("#saved-reply")).toHaveAttribute("data-id", id);
  await expect(restored.locator("#topics")).toContainText(independent);
  await expect(page.locator("#revision")).toHaveText("Revision 4");
  await expect(page.locator("#meetings button")).toHaveCount(0);
}

test("unrelated and peer work survives cleanup and historical recovery", async ({ page, context }) => {
  console.log("Recovery workflow seed", seed);
  const profile = mkdtempSync(join(tmpdir(), "daymark-health-"));
  let host = worker(profile);
  try {
    await host.attach(page);
    await generate(page);
    const reply = await peerEdit(page, profile);
    await receive(page);
    await host.stop(true);
    await page.close();
    host = worker(profile);
    const next = await context.newPage();
    await host.attach(next);
    await prune(next);
    const current = join(profile, "primary.daymark");
    const original = readFileSync(current);
    await recover(next, host, reply);
    expect(readFileSync(current).equals(original)).toBe(true);
    expect(readdirSync(join(profile, "settings", "rollback"))).toHaveLength(1);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
