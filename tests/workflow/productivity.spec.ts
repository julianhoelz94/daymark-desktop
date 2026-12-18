/** @file Move a thought through Inbox while the original meeting draft stays in its own file. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);

/** Create a saved origin with a keyboard-only setup.
 * @param page - Bound workspace in a generated profile.
 * @param name - Unique name scoped to one repository.
 */
async function meeting(page: Page, name: string) {
  const key = page.keyboard;
  await expect(page.locator("#create")).toBeFocused();
  await key.press("Enter");
  await expect(page.locator("#topic")).toBeFocused();
  await key.insertText("Team " + name);
  await key.press("Enter");
  await expect(page.locator("#meeting")).toBeFocused();
  await key.insertText("Planning " + name);
  await key.press("Enter");
  await expect(page.locator("#add-point")).toBeFocused();
  await key.press("ControlOrMeta+Shift+p");
  await expect(page.locator("#tab-pin")).toHaveAttribute("aria-pressed", "true");
}

/** Verify an actual backward selection, including its direction.
 * @param page - Active meeting editor.
 * @param draft - Original text.
 */
async function selection(page: Page, draft: string) {
  const line = page.locator("#add-point");
  await expect(line).toBeFocused();
  await expect(line).toHaveValue(draft);
  const range = await line.evaluate((node: HTMLTextAreaElement) => [
    node.selectionStart,
    node.selectionEnd,
    node.selectionDirection,
  ]);
  expect(range).toEqual([draft.length - 1, draft.length, "backward"]);
}

/** File an idea from a live selection and display it beside its meeting.
 * @param page - Source with a focused point composer.
 * @param name - Synthetic topic discriminator.
 * @returns Visible destination identity and selected words.
 */
async function link(page: Page, name: string) {
  const key = page.keyboard;
  const draft = "Unfinished " + name;
  await key.insertText(draft);
  await key.press("Shift+ArrowLeft");
  await key.press("ControlOrMeta+k");
  await expect(page.locator("#command-query")).toBeFocused();
  await key.press("Escape");
  await selection(page, draft);
  await key.press("ControlOrMeta+Shift+Space");
  await expect(page.locator("#capture-idea")).toBeFocused();
  const destination = page.locator("#inbox-target");
  await expect(destination).toContainText("primary.daymark");
  const target = await destination.innerText();
  await key.press("Escape");
  await selection(page, draft);
  await key.press("ControlOrMeta+Shift+Space");
  await expect(page.locator("#capture-idea")).toBeFocused();
  await key.insertText("Follow " + name);
  await key.press("Enter");
  await expect(page.locator("#inbox-count")).toHaveText("1");
  await selection(page, draft);
  await key.press("ControlOrMeta+k");
  await key.insertText("Open Inbox");
  await key.press("Enter");
  const follow = page.locator('[id^="inbox-follow-"]');
  await expect(follow).toBeFocused();
  await key.press("Enter");
  await expect(page.locator('[id^="inbox-beside-"]')).toBeFocused();
  await key.press("Enter");
  await expect(page.locator("#layout-pane")).toContainText("Follow " + name);
  await expect(page.locator("#inbox-count")).toHaveText("0");
  await selection(page, draft);
  await expect(page.locator("#draft-state")).toContainText("Draft saved");
  return { target, draft };
}

/** Reach a saved file on the picker and verify the split, tab and cursor after a forced stop.
 * @param page - Fresh host binding.
 * @param draft - Original unfinished question.
 * @param name - Expected second-view title.
 */
async function resume(page: Page, draft: string, name: string) {
  const key = page.keyboard;
  await expect(page.locator("#create")).toBeFocused();
  for (let count = 0; count < 12; count++) {
    if (await page.locator("#open").evaluate((e) => e === document.activeElement)) break;
    await key.press("Tab");
  }
  await expect(page.locator("#open")).toBeFocused();
  await key.press("Enter");
  await expect(page.locator("#layout-pane")).toContainText("Follow " + name);
  await expect(page.locator("#tab-pin")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#meeting-name")).toHaveText("Planning " + name);
  await selection(page, draft);
  await expect(page.locator("#inbox-count")).toHaveText("0");
  await key.press("F6");
  await expect(page.locator("#action-name")).toHaveText("Follow " + name);
  await expect(page.locator("#source-reply")).toBeVisible();
}

test("keyboard capture, linked filing and restart stay with each open repository", async ({
  page,
  context,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-productivity-"));
  let host = worker(folder);
  try {
    const first = "Harbor " + seed;
    const other = "Field " + seed;
    await host.attach(page);
    await meeting(page, first);
    const one = await link(page, first);
    const second = await context.newPage();
    await host.attach(second, "other");
    await meeting(second, other);
    const two = await link(second, other);
    expect(two.target).not.toEqual(one.target);
    await expect(page.locator("#layout-pane")).toContainText("Follow " + first);
    await host.stop(true);
    await page.close();
    await second.close();
    host = worker(folder);
    const left = await context.newPage();
    const right = await context.newPage();
    await host.attach(left);
    await host.attach(right, "other");
    await resume(left, one.draft, first);
    await resume(right, two.draft, other);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});
