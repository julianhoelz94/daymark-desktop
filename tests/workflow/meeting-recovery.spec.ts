/** @file Check completion and recovery of pending paragraphs against independent windows. */
import { test, expect, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { worker } from "./worker";

const title = "Paper selection";
const other = "Stock order";
const correction = "Cream paper";
const local = "First line\nLocal note";
const separate = "Keep this order";

/**
 * Save one field through the ordinary keyboard flow.
 * @param page - Active offline window.
 * @param selector - Form control to edit.
 * @param value - Synthetic text.
 */
async function enter(page: Page, selector: string, value: string): Promise<void> {
  const field = page.locator(selector);
  await field.fill(value);
  await field.press("Enter");
}

/**
 * Pause the document clock to keep clicks deterministically before the autosave delay.
 * @param page - Initial window.
 * @param host - Synthetic repository service.
 */
async function create(page: Page, host: ReturnType<typeof worker>): Promise<void> {
  await page.clock.install({ time: new Date("2026-12-18T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-18T12:01:00Z"));
  await host.attach(page);
  await page.locator("#create").click();
  await enter(page, "#topic", "Press");
  await enter(page, "#meeting", title);
  await expect(page.locator("#meeting-name")).toHaveText(title);
}

/**
 * Open another workspace bound to the same repository without copying local drafts.
 * @param page - First workspace.
 * @param host - Shared owner.
 * @returns Fresh window.
 */
async function another(page: Page, host: ReturnType<typeof worker>) {
  await page.locator("#new-window").click();
  await expect(page.locator("main")).not.toHaveAttribute("inert", "");
  const second = await page.context().newPage();
  await host.attach(second, "second");
  return second;
}

test("complete meeting commits the pending correction before the completion timestamp", async ({
  page,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-complete-"));
  const host = worker(profile);
  try {
    await create(page, host);
    await enter(page, "#add-point", "Which stock?");
    await enter(page, ".agenda-response", "Blue paper");
    await expect(page.locator("#revision")).toHaveText("Revision 4");
    await page.locator("#saved-reply").click();
    await page.locator('[id^="reply-text-"]').fill(correction);
    await page.getByRole("button", { name: "Complete meeting", exact: true }).click();
    const stamp = page.locator("#timeline-completed");
    await expect(stamp).toBeVisible();
    await expect(page.locator("#revision")).toHaveText("Revision 6");
    const second = await another(page, host);
    await expect(second.locator("#saved-reply")).toHaveText(correction);
    await expect(second.locator("#timeline-completed")).toHaveText((await stamp.textContent())!);
    await second.getByRole("button", { name: "Meeting history" }).click();
    const events = second.locator("dialog.timeline section button");
    await expect(events.nth(0)).toHaveText("Revision 6 · timeline · complete");
    await expect(events.nth(1)).toHaveText("Revision 5 · agenda · reply");
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});

/**
 * Keep local note wording as a draft without sending a mutation.
 * @param page - Meeting editor.
 * @param value - Local text.
 */
async function retain(page: Page, value: string): Promise<void> {
  await page.locator("#compose-note").click();
  const note = page.locator("#meeting-note");
  await note.fill(value);
  await note.press("Escape");
  await expect(note).toBeHidden();
}

/**
 * Resolve the one orphan, commit the unrelated draft, then recover in the original window.
 * @param page - First window after the second window removes its selected meeting.
 */
async function restore(page: Page): Promise<void> {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  const recovery = page.locator("#draft-recovery");
  await expect(recovery.locator("textarea")).toHaveValue(local);
  await recovery.getByRole("button", { name: "Discard this draft" }).click();
  await expect(recovery.locator(".draft-conflict")).toHaveCount(0);
  await page.locator("#meetings button").filter({ hasText: other }).click();
  await page.locator("#compose-note").click();
  await expect(page.locator("#meeting-note")).toHaveValue(separate);
  await page.locator("#meeting-note").press("Enter");
  await expect(page.locator("#note-body")).toHaveText(separate);
  await page.locator("#timeline-open").click();
  await page.getByRole("button", { name: "Recycle bin", exact: true }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  await page.getByRole("button", { name: /Restore deletion/ }).click();
  await expect(page.locator("#meetings button")).toHaveCount(2);
}

test("remote meeting deletion exposes its draft without discarding another meeting's note", async ({
  page,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-orphan-"));
  let host = worker(profile);
  try {
    await create(page, host);
    await page.locator("#new-meeting").click();
    await enter(page, "#meeting", other);
    await expect(page.locator("#meeting-name")).toHaveText(other);
    await retain(page, separate);
    await page.locator("#meetings button").filter({ hasText: title }).click();
    await retain(page, local);
    const second = await another(page, host);
    await second.locator("#meetings button").filter({ hasText: title }).click();
    await second.getByRole("button", { name: "Delete meeting", exact: true }).click();
    await second.getByRole("button", { name: "Move to recycle bin" }).click();
    await expect(second.locator("#meetings button")).toHaveCount(1);
    await restore(page);
    await page.locator("#close").click();
    await expect(page.locator("#open")).toBeVisible();
    await host.stop();
    host = worker(profile);
    const next = await page.context().newPage();
    await host.attach(next);
    await next.locator("#open").click();
    await next.locator("#meetings button").filter({ hasText: title }).click();
    await expect(next.locator("#note-body")).toBeHidden();
    await next.locator("#meetings button").filter({ hasText: other }).click();
    await expect(next.locator("#note-body")).toHaveText(separate);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
