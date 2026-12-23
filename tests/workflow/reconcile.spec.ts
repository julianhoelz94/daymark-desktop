/** @file Fork one closed synthetic profile, edit independently and review both versions after restart. */
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workspace } from "../../native-ui/bridge";
import { worker } from "./worker";

/**
 * Enter text through the standard paragraph or date editor.
 * @param page - Active desktop window.
 * @param selector - A visible field.
 * @param value - Fictional content.
 */
async function enter(page: Page, selector: string, value: string) {
  const field = page.locator(selector);
  await field.fill(value);
  await field.press("Enter");
}

/**
 * Seed an open question and a repeating task with an independent deadline.
 * @param page - Main profile before closing for the fork.
 */
async function seed(page: Page) {
  let data = await send<Workspace>(page, { kind: "create" });
  /**
   * Prepare the shared baseline through production commands before either device edits it.
   * @param intent - One fixture operation.
   */
  async function commit(intent: object): Promise<void> {
    data = await send<Workspace>(page, {
      kind: "execute",
      command: { version: 1, expectedRevision: data.revision, mutationId: randomUUID(), ...intent },
    });
  }
  await commit({ kind: "topic", title: "Coastlines" });
  const topicId = data.topics[0].id;
  await commit({
    kind: "agenda",
    edit: {
      kind: "create",
      topicId,
      title: "Cover review",
      day: "2028-01-31",
      point: { text: "Which proof should we use?" },
    },
  });
  await commit({
    kind: "task",
    topicId,
    action: { title: "Check the colours", planned: ["2028-01-31"], due: "2028-02-02" },
  });
  await commit({
    kind: "workflow",
    feature: "taskflow",
    edit: {
      kind: "start",
      occurrenceId: data.occurrences[0].id,
      today: "2028-01-31",
      rule: {
        frequency: "daily",
        interval: 1,
        start: "2028-01-31",
        weekdays: [],
        stop: null,
        missed: "one",
      },
    },
  });
  await send(page, { kind: "close" });
}

/**
 * Start an independent offline desktop with a stable recurrence date.
 * @param host - Native worker for this profile.
 * @param page - Unbound browser surface.
 */
async function attach(host: ReturnType<typeof worker>, page: Page) {
  await page.clock.install({ time: new Date("2028-01-31T12:00:00Z") });
  await page.clock.pauseAt(new Date("2028-01-31T12:01:00Z"));
  await host.attach(page);
}

/**
 * Capture different replies and deadlines on both devices, completing the same daily occurrence.
 * @param page - Unbound window with the same starting file.
 * @param reply - Independent answer.
 * @param deadline - Competing deadline.
 */
async function offline(page: Page, reply: string, deadline: string) {
  await page.locator("#open").click();
  await page.locator("#week-open").waitFor();
  if (await page.locator("#meeting-name").isHidden()) await page.locator("#meetings button").click();
  await page.locator('[id^="compose-reply-"]').click();
  await enter(page, ".agenda-response", reply);
  await expect(page.locator("#saved-reply")).toHaveText(reply);
  const task = page.locator("#actions button");
  if (await task.isHidden()) await page.locator("#tasks-open").click();
  await task.click();
  await enter(page, "#week-due", deadline);
  await expect(page.locator("#due-date")).toHaveText(deadline);
  await page.locator("#week-status").selectOption("completed");
  await expect(page.locator("#flow-history option")).toHaveCount(2);
}

/**
 * Use the test-only delivery pipe or retrieve a fresh projection through the production read path.
 * @param page - Profile receiving changes.
 * @param message - Native envelope or the test-only delivery request.
 * @returns Verified response from the owner.
 */
async function send<T>(page: Page, message: object): Promise<T> {
  const response = await page.evaluate(async (receive) => {
    const host = window as unknown as {
      requestFromWindow: (request: object) => Promise<{ data?: unknown; error?: string }>;
    };
    return host.requestFromWindow(receive);
  }, message);
  expect(response.error).toBeUndefined();
  return response.data as T;
}

test("defer, restart and resolve the same deadline without losing either reply or duplicating a successor", async ({
  browser,
  page,
}) => {
  const a = mkdtempSync(join(tmpdir(), "daymark-review-a-"));
  const b = mkdtempSync(join(tmpdir(), "daymark-review-b-"));
  let left = worker(a);
  let right = worker(b);
  try {
    await attach(left, page);
    await seed(page);
    copyFileSync(join(a, "primary.daymark"), join(b, "primary.daymark"));
    const peer = await browser.newPage({ offline: true });
    await attach(right, peer);
    await Promise.all([
      offline(page, "Use blue", "03.02.2028"),
      offline(peer, "Use green", "04.02.2028"),
    ]);
    await peer.close();
    await right.stop();
    right = worker(b);
    copyFileSync(join(b, "primary.daymark"), join(a, "peer.daymark"));
    expect(await send(page, { kind: "testExchange" })).toMatchObject({ conflicts: 1 });
    await page.locator("#file-options").click();
    await page.locator("#sync-open").click();
    await expect(page.locator(".sync-comparison")).toContainText("03.02.2028");
    await expect(page.locator(".sync-comparison")).toContainText("04.02.2028");
    await page.getByRole("button", { name: "Review later" }).click();
    await expect(page.locator(".sync-conflict")).toContainText("Deferred");
    await page.close();
    await left.stop(true);
    left = worker(a);
    const reopened = await browser.newPage({ offline: true });
    await attach(left, reopened);
    await reopened.locator("#open").click();
    await reopened.locator("#sync-state").click();
    await reopened.getByRole("button", { name: "Accept incoming" }).click();
    await expect(reopened.locator("#sync-center")).toHaveCount(0);
    const result = await send<Workspace>(reopened, {
      kind: "execute",
      command: { version: 1, kind: "read" },
    });
    expect(result.replies.map((r) => r.text).sort()).toEqual(["Use blue", "Use green"]);
    expect(result.occurrences).toHaveLength(2);
    expect(result.occurrences[0]).toMatchObject({ due: "2028-02-04", status: "completed" });
    expect(result.occurrences[1].originalKey).toBe("2028-02-01");
    await reopened.locator("#close").click();
    await expect(reopened.locator("#open")).toBeVisible();
    copyFileSync(join(a, "primary.daymark"), join(b, "peer.daymark"));
    const other = await browser.newPage({ offline: true });
    await attach(right, other);
    await other.locator("#open").click();
    await expect(other.locator("#sync-state")).toHaveAttribute("data-state", "syncLocal");
    await expect(other.locator("#sync-state")).toBeHidden();
    expect(await send(other, { kind: "testExchange" })).toMatchObject({ conflicts: 0 });
    expect(await send(other, { kind: "testExchange" })).toMatchObject({ conflicts: 0, received: 0 });
    const verified = await send<Workspace>(other, {
      kind: "execute",
      command: { version: 1, kind: "read" },
    });
    expect(verified.replies).toEqual(result.replies);
    expect(verified.occurrences).toEqual(result.occurrences);
    await other.close();
    await reopened.close();
  } finally {
    await Promise.all([left.stop(), right.stop()]);
    for (const path of [a, b]) rmSync(path, { recursive: true, force: true });
  }
});
