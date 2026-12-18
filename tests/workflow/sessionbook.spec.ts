/** @file Offline catalogue versions, repeated meetings and explicit carryover with a second window. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
const title = "Druck 海 " + seed;
const guide = "Review the paper sample " + seed;

/**
 * Keep each meeting command in its reading column and each open dialog within the viewport.
 * @param page - A meeting with all workflow extensions mounted.
 */
async function checkControls(page: Page) {
  for (const [width, height] of [
    [1366, 850],
    [900, 700],
  ]) {
    await page.setViewportSize({ width, height });
    const problems = await page.evaluate(async () => {
      await document.fonts.ready;
      const clipped: string[] = [];
      const controls = document.querySelectorAll<HTMLElement>(
        "#meeting-commands,#meeting-commands button,.session-context button,#suggest-point,dialog[open].sessionbook",
      );
      for (const node of controls) {
        const rect = node.getBoundingClientRect();
        if (
          rect.width === 0 ||
          rect.left < 0 ||
          rect.right > innerWidth + 1 ||
          node.scrollWidth > node.clientWidth + 1
        )
          clipped.push(node.id || node.tagName);
      }
      return clipped;
    });
    expect(problems, "Clipped meeting controls at " + width).toEqual([]);
    await expect(page.locator("#reschedule-meeting")).toBeInViewport({ ratio: 1 });
  }
}

/**
 * Measure the page clock from command activation to the correct focus event, excluding driver waits.
 * @param page - Workspace with templates, tasks and an existing series.
 * @param target - Focus target.
 * @param action - Keyboard or pointer action to time.
 */
async function focusTime(page: Page, target: string, action: () => Promise<void>) {
  await page.evaluate((id) => {
    const kind = id === "meeting" ? "click" : "keydown";
    document.addEventListener(kind, () => performance.mark("capture-start"), {
      capture: true,
      once: true,
    });
    /** Stop only for the requested editor. @param event - Actual focus change. */
    function finish(event: FocusEvent) {
      if ((event.target as HTMLElement).id !== id) return;
      performance.measure("capture-" + id, "capture-start");
      document.removeEventListener("focusin", finish);
    }
    document.addEventListener("focusin", finish);
  }, target);
  await action();
  await expect(page.locator("#" + target)).toBeFocused();
}

/**
 * Qualify both the new-meeting click and first writable point with real repository commits.
 * @param page - Reopened repository with three weekly meetings.
 */
async function timing(page: Page) {
  const n = 20;
  for (let i = 0; i < n; i++) {
    await focusTime(page, "meeting", () => page.locator("#new-meeting").click());
    await focusTime(page, "add-point", () => page.keyboard.press("Enter"));
  }
  const samples = await page.evaluate(() =>
    ["meeting", "add-point"].map((id) =>
      performance
        .getEntriesByName("capture-" + id)
        .map((mark) => mark.duration)
        .sort((a, b) => a - b),
    ),
  );
  for (const [i, times] of samples.entries()) {
    expect(times).toHaveLength(n);
    const p95Ms = times[Math.ceil(n * 0.95) - 1];
    console.log(
      "Cloud meeting focus",
      JSON.stringify({
        seed,
        n,
        trigger: i ? "enterToPoint" : "clickToTitle",
        meetingsBefore: 3,
        templates: 1,
        tasks: 1,
        series: 1,
        p95Ms,
        medianMs: (times[9] + times[10]) / 2,
      }),
    );
    expect(p95Ms).toBeLessThan(1000);
  }
}

/** Begin with only a topic. @param page - New desktop in the offline harness. */
async function start(page: Page) {
  await page.locator("#create").click();
  await page.locator("#topic").fill("Studio " + seed);
  await page.locator("#topic").press("Enter");
  await expect(page.locator("#meeting")).toBeFocused();
}

/** Create the first meeting without imported agenda items. @param page - Empty topic or task. */
async function meeting(page: Page) {
  await page.locator("#new-meeting").click();
  await page.locator("#meeting-date").fill("31.01.2032");
  await page.locator("#meeting").fill("Review " + seed);
  await page.locator("#meeting").press("Enter");
  await expect(page.locator("#add-point")).toBeFocused();
  await expect(page.locator(".agenda-row")).toHaveCount(0);
}

/**
 * Add a single typed question and wait for its acknowledgement.
 * @param page - Current meeting.
 * @param index - Position in the generated discussion.
 */
async function point(page: Page, index: number) {
  await page.locator("#compose-point").click();
  await page.locator("#add-point").fill("Point " + index + " " + seed);
  await page.locator("#add-point").press("Enter");
  await expect(page.locator(".agenda-row")).toHaveCount(index);
}

/**
 * Verify that the independent catalogue and the same-named task produce distinct sources.
 * @param page - Blank repository with a topic.
 * @returns Stable referenced task ID.
 */
async function catalogue(page: Page) {
  await page.locator("#templates").click();
  await page.locator("#new-template").click();
  await page.locator("#template-title").fill(title);
  await page.locator("#template-category").fill("Proofs");
  await page.locator("#template-guidance").fill(guide);
  await page.locator("#save-template").click();
  await expect(page.locator(".session-template")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.locator("#new-task").click();
  await page.locator("#task").fill(title);
  await page.locator("#task").press("Enter");
  await expect(page.locator("#action-name")).toHaveText(title);
  const task = await page.locator("#action-name").getAttribute("data-id");
  await meeting(page);
  for (const kind of ["templateId", "taskId"]) {
    await page.locator("#compose-point").click();
    await page.locator("#suggest-point").click();
    await page.locator("#suggest-query").fill("海");
    await expect(page.locator(".session-list button")).toHaveCount(2);
    await page.locator(".session-" + kind).press("Enter");
    await expect(page.locator(".agenda-response")).toBeFocused();
  }
  await expect(page.locator(".agenda-row")).toHaveCount(2);
  await page.locator("#templates").click();
  await page.locator('[id^="edit-template-"]').click();
  await page.locator("#template-guidance").fill("Revised " + seed);
  await page.locator("#save-template").click();
  await expect(page.locator(".session-template")).toContainText("Revised");
  await page.keyboard.press("Escape");
  await expect(page.locator("#point-start")).toBeHidden();
  return task!;
}

/**
 * Create two further weekly meetings and carry exactly one point into the second.
 * @param page - Meeting with two suggestions.
 * @returns Preserved meeting and source question identities.
 */
async function repeat(page: Page) {
  await point(page, 3);
  const source = await page.locator("#saved-point").getAttribute("data-id");
  await page.locator("#reschedule-meeting").scrollIntoViewIfNeeded();
  await checkControls(page);
  await page.locator("#repeat-meeting").click();
  await checkControls(page);
  await expect(page.locator("#series-dates")).toContainText("07.02.2032");
  await expect(page.locator("#series-dates")).toContainText("14.02.2032");
  await page.locator("#series-confirm").click();
  const tabs = page.locator("#meetings button[data-id]");
  await expect(tabs).toHaveCount(3);
  const ids = await tabs.evaluateAll((items) => items.map((item) => item.getAttribute("data-id")!));
  expect(new Set(ids).size).toBe(3);
  await page.locator("#postpone-" + source).click();
  await page.locator("#postpone-target").selectOption(ids[1]);
  await page.locator("#postpone-confirm").click();
  await expect(page.locator("#meeting-name")).toHaveAttribute("data-id", ids[1]);
  await expect(page.locator(".agenda-row")).toHaveCount(1);
  await expect(page.locator(".session-guide")).toHaveText(guide);
  return { ids, source };
}

/**
 * Open an exact meeting and verify the agenda after a process restart.
 * @param page - Reopened repository.
 * @param id - Stable meeting ID.
 * @param count - Number of questions expected.
 */
async function check(page: Page, id: string, count: number) {
  await page.locator('#meetings button[data-id="' + id + '"]').click();
  await expect(page.locator("#meeting-name")).toHaveAttribute("data-id", id);
  await expect(page.locator(".agenda-row")).toHaveCount(count);
}

test("historical template and exact task links survive a skipped carryover and offline restart", async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "daymark-series-"));
  let host = worker(dir);
  try {
    await host.attach(page);
    await start(page);
    const task = await catalogue(page);
    const { ids, source } = await repeat(page);
    await host.stop(true);
    await page.close();
    host = worker(dir);
    const reopened = await page.context().newPage();
    await host.attach(reopened);
    await reopened.locator("#open").click();
    await check(reopened, ids[2], 0);
    await check(reopened, ids[1], 1);
    await reopened.locator("#carry-" + source).click();
    await expect(reopened.locator("#meeting-name")).toHaveAttribute("data-id", ids[0]);
    await expect(reopened.locator(".agenda-row")).toHaveCount(3);
    await expect(reopened.locator(".session-guide")).toHaveText(guide);
    await reopened.locator('[id^="discuss-"]').click();
    await expect(reopened.locator("#action-name")).toHaveAttribute("data-id", task);
    await check(reopened, ids[0], 3);
    await race(reopened, host, ids, 1);
    await check(reopened, ids[2], 0);
    if (process.env.DAYMARK_AGENDA_TIMING === "1") await timing(reopened);
  } finally {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Cancel once while creating, then create and postpone exactly two points atomically.
 * @param page - Meeting with three unanswered points.
 * @returns Stable source and destination meeting IDs.
 */
async function carry(page: Page) {
  for (const cancel of [true, false]) {
    await page.locator("#postpone-unanswered").click();
    await page.locator(".session-check input").last().uncheck();
    await expect(page.locator("#postpone-count")).toContainText("2");
    await page.locator("#postpone-target").selectOption("new");
    await page.locator("#postpone-title").fill("Review " + seed);
    await page.locator("#postpone-day").fill("07.02.2032");
    if (cancel) {
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page.locator("#meetings button[data-id]")).toHaveCount(1);
    } else await page.locator("#postpone-confirm").click();
  }
  await expect(page.locator(".agenda-row")).toHaveCount(2);
  const tabs = page.locator("#meetings button[data-id]");
  const ids = await tabs.evaluateAll((items) => items.map((item) => item.getAttribute("data-id")!));
  await page.locator("#reschedule-meeting").click();
  await page.locator("#meeting-new-date").fill("09.02.2032");
  await page.locator("#reschedule-confirm").click();
  await expect(page.locator("#meeting-day")).toHaveText("09.02.2032");
  await expect(page.locator("#meeting-name")).toHaveAttribute("data-id", ids[1]);
  await page.locator('[id^="carry-"]').first().click();
  await expect(page.locator("#meeting-name")).toHaveAttribute("data-id", ids[0]);
  await expect(page.locator(".agenda-row")).toHaveCount(3);
  return ids;
}

/**
 * Add a competing answer while the first window has an unconfirmed selection.
 * @param page - First window.
 * @param host - Command owner for both windows.
 * @param ids - Reviewed source and destination.
 * @param count - Number of previously postponed points.
 */
async function race(page: Page, host: ReturnType<typeof worker>, ids: string[], count: number) {
  await page.locator("#new-window").click();
  await expect(page.locator("main")).not.toHaveAttribute("inert", "");
  const second = await page.context().newPage();
  await host.attach(second, "second");
  await check(second, ids[0], 3);
  await page.bringToFront();
  const target = await page.locator(".agenda-row").last().getAttribute("data-id");
  await page.locator("#postpone-" + target).click();
  await page.locator("#postpone-target").selectOption(ids[1]);
  await second.bringToFront();
  await second.locator("#compose-reply-" + target).click();
  const field = second.locator("#add-reply-" + target);
  await field.fill("Late " + seed);
  await field.press("Enter");
  await expect(second.locator("#saved-reply")).toHaveText("Late " + seed);
  await page.bringToFront();
  await page.locator("#postpone-confirm").click();
  await expect(page.locator("dialog blockquote")).toHaveText("Late " + seed);
  await expect(page.locator("#postpone-confirm")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.locator("#saved-reply")).toHaveText("Late " + seed);
  await check(page, ids[1], count);
}

test("two of three are postponed and a competing answer pauses the remaining transfer", async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "daymark-postpone-"));
  const host = worker(dir);
  try {
    await host.attach(page);
    await start(page);
    await meeting(page);
    for (const index of [1, 2, 3]) await point(page, index);
    const ids = await carry(page);
    await race(page, host, ids, 2);
  } finally {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
