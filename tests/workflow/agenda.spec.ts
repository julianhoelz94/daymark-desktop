/** @file Write and recover ordered meeting content on a disposable offline Rust worker. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);

/**
 * Reach an editable field using ordinary tab stops, with a bound to avoid looping on a focus bug.
 * @param page - Active offline window.
 * @param id - Stable target field.
 */
async function reach(page: Page, id: string) {
  for (let i = 0; i < 15; i++) {
    if (await page.locator("#" + id).evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(page.locator("#" + id)).toBeFocused();
}

/**
 * Measure confirmation to focus of the first writable field after commit, on the document clock.
 * @param page - Workspace with its first topic and a blank meeting.
 * @returns Milliseconds including Rust command transport, SQLite commit and rendering.
 */
async function confirm(page: Page) {
  await expect(page.locator("#meeting")).toBeFocused();
  await page.evaluate(() => {
    document.addEventListener("keydown", () => performance.mark("meeting-confirmed"), { once: true });
    /** Mark exactly the first point focus after the local save. @param event - Focus entering the workspace. */
    function focused(event: FocusEvent) {
      if ((event.target as HTMLElement).id !== "add-point") return;
      performance.measure("meeting-ready", "meeting-confirmed");
      document.removeEventListener("focusin", focused);
    }
    document.addEventListener("focusin", focused);
  });
  await page.keyboard.press("Enter");
  await expect(page.locator("#add-point")).toBeFocused();
  return page.evaluate(() => performance.getEntriesByName("meeting-ready").at(-1)!.duration);
}

/**
 * Save one question and two answers, then an unanswered question and independent writing.
 * @param page - Workspace with a committed blank meeting.
 */
async function capture(page: Page) {
  const keyboard = page.keyboard;
  await keyboard.insertText("First " + seed);
  await keyboard.press("Enter");
  const response = page.locator(".agenda-response:visible");
  await expect(response).toBeFocused();
  await expect(page.locator("#meeting-view textarea:visible")).toHaveCount(1);
  const first = await response.getAttribute("id");
  await keyboard.insertText("Grüße " + seed);
  await keyboard.press("Shift+Enter");
  await keyboard.insertText("Second line");
  await keyboard.press("Enter");
  await expect(page.locator("#saved-reply")).toHaveText("Grüße " + seed + "\nSecond line");
  await expect(response).toBeFocused();
  await expect(page.locator("#task")).toBeHidden();
  await keyboard.insertText("Another " + seed);
  await keyboard.press("Enter");
  await expect(page.locator(".agenda-answer")).toHaveCount(2);
  await keyboard.press("ArrowDown");
  await expect(page.locator("#add-point")).toBeFocused();
  await keyboard.insertText("Second " + seed);
  await keyboard.press("Enter");
  await expect(response).toBeFocused();
  const second = await response.getAttribute("id");
  expect(second).not.toBe(first);
  await keyboard.press("ArrowUp");
  await expect(page.locator("#" + first)).toBeFocused();
  await keyboard.press("ArrowDown");
  await expect(page.locator("#" + second)).toBeFocused();
  await keyboard.press("ControlOrMeta+2");
  await expect(page.locator("#meeting-note")).toBeFocused();
  await expect(page.locator("#meeting-view textarea:visible")).toHaveCount(1);
  await keyboard.insertText("Note " + seed);
  await keyboard.press("Enter");
  await expect(page.locator("#meeting-decision")).toBeFocused();
  await keyboard.insertText("Agreed " + seed);
  await keyboard.press("Escape");
  await expect(page.locator("#meeting-decision")).toBeHidden();
  await keyboard.press("ControlOrMeta+3");
  await expect(page.locator("#meeting-decision")).toBeFocused();
  await expect(page.locator("#meeting-decision")).toHaveValue("Agreed " + seed);
  await keyboard.press("Enter");
  await expect(page.locator("#add-point")).toBeFocused();
  await expect(page.locator("#awaiting-summary")).toHaveText("1 awaiting a reply");
}

/**
 * Collect a quick local baseline on demand. Record the dataset size of every slow run.
 * @param page - Reopened repository with one topic, one meeting, two questions and two answers.
 */
async function benchmark(page: Page) {
  const samples = [];
  for (let index = 0; index < 20; index++) {
    await page.locator("#new-meeting").click();
    const ms = await confirm(page);
    samples.push({ ms, meetingsBefore: index + 1 });
  }
  const times = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  console.log(
    "Cloud confirmation baseline",
    JSON.stringify({
      seed,
      topics: 1,
      points: 2,
      replies: 2,
      tasks: 0,
      samples: samples.length,
      medianMs: (times[9] + times[10]) / 2,
      p95Ms: times[18],
      slow: samples.filter((sample) => sample.ms >= 1000),
    }),
  );
}

test("keyboard notes keep two replies, a decision and one unanswered question after restart", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-agenda-"));
  let host = worker(folder);
  try {
    await host.attach(page);
    await expect(page.locator("#create")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#topic")).toBeFocused();
    await page.keyboard.insertText("Studio " + seed);
    await page.keyboard.press("Enter");
    const ms = await confirm(page);
    console.log(
      "Cloud keyboard capture",
      JSON.stringify({ seed, ms, topics: 1, meetings: 1, points: 0 }),
    );
    await capture(page);
    await host.stop(true);
    await page.close();
    host = worker(folder);
    const next = await page.context().newPage();
    await host.attach(next);
    await expect(next.locator("#create")).toBeFocused();
    await reach(next, "open");
    await next.keyboard.press("Enter");
    await expect(next.locator(".agenda-row")).toHaveCount(2);
    const answers = next.locator(".agenda-row").first().locator(".agenda-answer");
    await expect(answers).toHaveCount(2);
    await expect(answers.first()).toContainText("Grüße " + seed + "\nSecond line");
    await expect(answers.last()).toContainText("Another " + seed);
    await expect(next.locator(".agenda-row").last()).toContainText("Awaiting reply");
    await expect(next.locator("#note-body")).toHaveText("Note " + seed);
    await expect(next.locator("#decision-body")).toHaveText("Agreed " + seed);
    await expect(next.locator("#awaiting-summary")).toHaveText("1 awaiting a reply");
    if (process.env.DAYMARK_AGENDA_TIMING === "1") await benchmark(next);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("rename, edit a reply and create its action after an automatic note save", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-writing-"));
  let host = worker(folder);
  try {
    await host.attach(page);
    await page.locator("#create").click();
    await page.locator("#topic").fill("Garden " + seed);
    await page.locator("#topic").press("Enter");
    await page.locator("#meeting").fill("Review " + seed);
    await confirm(page);
    await page.locator("#meeting-name").click();
    await expect(page.locator("#rename")).toBeFocused();
    await page.locator("#rename").fill("Revised " + seed);
    await page.locator("#rename").press("Enter");
    await expect(page.locator("#meeting-name")).toHaveText("Revised " + seed);
    await page.locator("#compose-note").click();
    await expect(page.locator("#meeting-note")).toBeFocused();
    await page.keyboard.insertText("Automatic " + seed);
    // Topic, meeting, rename and note have committed. No Enter or blur triggered the note save.
    await expect(page.locator("#revision")).toHaveText("Revision 4");
    await host.stop(true);
    await page.close();
    host = worker(folder);
    const next = await page.context().newPage();
    await host.attach(next);
    await next.locator("#open").click();
    await expect(next.locator("#note-body")).toHaveText("Automatic " + seed);
    await expect(next.locator("#meeting-name")).toHaveText("Revised " + seed);
    await linkEditedAnswer(next);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

/**
 * Select the saved answer explicitly and verify that editing preserves its eventual action target.
 * @param page - Reopened meeting with a saved note.
 */
async function linkEditedAnswer(page: Page) {
  await page.locator("#compose-decision").click();
  await expect(page.locator("#meeting-decision")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.locator("#add-point")).toBeFocused();
  await page.keyboard.insertText("Quantity " + seed);
  await page.keyboard.press("Enter");
  await expect(page.locator(".agenda-response:visible")).toBeFocused();
  await page.keyboard.insertText("Three");
  await page.keyboard.press("Enter");
  const reply = page.locator("#saved-reply");
  await expect(reply).toHaveText("Three");
  const id = (await reply.getAttribute("data-id"))!;
  await reply.press("Enter");
  const edit = page.locator("#reply-text-" + id);
  await expect(edit).toBeFocused();
  await edit.fill("Four " + seed);
  await edit.press("Enter");
  await expect(reply).toHaveText("Four " + seed);
  await expect(page.locator("#task")).toBeHidden();
  await page.locator("#link-reply-" + id).click();
  await expect(page.locator("#task")).toBeFocused();
  await page.keyboard.insertText("Order " + seed);
  await page.locator("#save-action").click();
  await expect(page.locator("#action-name")).toHaveText("Order " + seed);
  await page.locator("#source-reply").click();
  await expect(reply).toHaveAttribute("data-id", id);
  await expect(reply).toHaveText("Four " + seed);
}
