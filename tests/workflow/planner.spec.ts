/** @file Cross-week moves and typed navigation using the native command host in a disposable profile. */
import { expect, test, type Page, type Locator } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

/**
 * Commit a short field in the one active composition area.
 * @param page - Active workspace.
 * @param selector - Stable form control.
 * @param value - Synthetic text.
 */
async function enter(page: Page, selector: string, value: string): Promise<void> {
  if (selector === "#week-jump") await page.locator("#week-choose").click();
  const field = page.locator(selector);
  await field.fill(value);
  await field.press("Enter");
}

/**
 * Open a topic in a new disposable repository.
 * @param page - Offline window with the local transport.
 */
async function begin(page: Page): Promise<void> {
  await page.locator("#create").click();
  await enter(page, "#topic", "Studio");
  await expect(page.locator("#meeting")).toBeFocused();
}

/**
 * Keep the same title on both tasks to ensure all comparisons use occurrence identity.
 * @param page - Offline workspace with a writable topic.
 */
async function plans(page: Page): Promise<void> {
  for (const [planned, due] of [
    ["28.12.2026", "29.12.2026"],
    ["01.01.2027", "04.01.2027"],
  ]) {
    await page.locator("#new-task").click();
    await page.locator("#task").fill("Proof");
    await page.locator("#plan").fill(planned);
    await page.locator("#deadline").fill(due);
    await page.locator("#save-action").click();
    await expect(page.locator("#due-date")).toHaveText(due);
    if (planned === "28.12.2026") {
      await enter(page, "#week-add", "29.12.2026");
      await expect(page.locator("#planned-days")).toHaveText("28.12.2026, 29.12.2026");
    }
  }
  await page.locator("#week-show").click();
  await expect(page.locator(".planner-select")).toHaveCount(3);
}

/**
 * Pointer coordinates relative to a target's client rectangle.
 * @param target - Visible drag source or destination.
 * @param inset - Optional inset for the source's free corner.
 * @returns Pointer position.
 */
async function position(target: Locator, inset?: { x: number; y: number }) {
  const box = (await target.boundingBox())!;
  return { x: box.x + (inset?.x ?? box.width / 2), y: box.y + (inset?.y ?? box.height / 2) };
}

/**
 * Keyboard-select three plans, then hover the arrow while a real HTML drag is active.
 * @param page - Weekly planner on the final week of December.
 */
async function carry(page: Page): Promise<void> {
  const picks = page.locator(".planner-select");
  await expect(picks).toHaveCount(3);
  for (const pick of await picks.all()) await pick.press("Space");
  await expect(page.locator(".planner-selected")).toHaveCount(3);
  const from = await position(page.locator(".planner-selected").first(), { x: 4, y: 30 });
  const next = await position(page.locator("#week-next"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(next.x, next.y, { steps: 10 });
  await page.mouse.move(next.x + 1, next.y);
  const monday = page.locator('.planner-target[data-day="2027-01-04"]');
  await expect(monday).toBeVisible();
  const target = await position(monday);
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.move(target.x + 1, target.y);
  await expect(page.locator("#status")).toContainText("04.01.2027");
  await page.mouse.up();
  await expect(page.locator("#week-undo")).toBeVisible();
  await expect(page.locator(".planner-target")).toHaveCount(0);
}

/**
 * Compare visible identities, assignments and deadlines without using card text.
 * @param page - Mounted weekly calendar.
 * @returns Stable summary in date and occurrence order.
 */
async function cards(page: Page) {
  return page.locator(".week-card").evaluateAll((items) =>
    items.map((node) => {
      const { occurrence, day, role } = (node as HTMLElement).dataset;
      return { occurrence, day, role };
    }),
  );
}

test("one undo restores three weekly plans after restart and reviews a competing window", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-carry-"));
  let host = worker(folder);
  try {
    await page.setViewportSize({ width: 1366, height: 850 });
    await host.attach(page);
    await begin(page);
    await plans(page);
    const before = await cards(page);
    expect(before.map((row) => row.role)).toEqual(["plan", "both", "plan"]);
    await carry(page);
    const after = [
      { occurrence: before[0].occurrence, day: "2027-01-04", role: "plan" },
      { occurrence: before[2].occurrence, day: "2027-01-04", role: "both" },
    ];
    expect(await cards(page)).toEqual(after);
    await page.locator("#close").click();
    await expect(page.locator("#open")).toBeVisible();
    await host.stop();
    host = worker(folder);
    const opened = await page.context().newPage();
    await host.attach(opened);
    await opened.locator("#open").click();
    await opened.locator("#week-open").click();
    await enter(opened, "#week-jump", "04.01.2027");
    await expect(opened.locator(".week-card[data-role=both]")).toHaveAttribute("data-day", "2027-01-04");
    expect(await cards(opened)).toEqual(after);
    await opened.locator("#week-grid").press("ControlOrMeta+z");
    await expect(opened.locator(".week-card")).toHaveCount(1);
    await opened.locator("#week-previous").click();
    expect(await cards(opened)).toEqual(before);
    await carry(opened);
    await opened.locator("#new-window").click();
    await expect(opened.locator("main")).not.toHaveAttribute("inert", "");
    const other = await page.context().newPage();
    await host.attach(other, "second");
    await other.locator("#week-open").click();
    await enter(other, "#week-jump", "04.01.2027");
    await other.locator(".week-card[data-role=both] .week-complete").click();
    await expect(other.locator(".week-card[data-status=completed]")).toHaveCount(1);
    await opened.bringToFront();
    await opened.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    await expect(opened.locator(".week-card[data-status=completed]")).toHaveCount(1);
    await opened.locator("#week-grid").press("ControlOrMeta+z");
    await expect(opened.getByRole("button", { name: "Review latest changes" })).toBeVisible();
    expect(await cards(opened)).toEqual(after);
    await expect(opened.locator(".week-card[data-status=completed]")).toHaveCount(1);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

/**
 * Capture the same words twice. Only the second reply should own the new task.
 * @param page - Fresh topic in a writable workspace.
 * @returns The exact task and reply identifiers.
 */
async function origin(page: Page) {
  await page.locator("#meeting-date").fill("18.12.2026");
  await enter(page, "#meeting", "Cover");
  await enter(page, "#add-point", "Which image?");
  for (let i = 1; i <= 2; i++) {
    await enter(page, ".agenda-response", "Harbour");
    await expect(page.locator(".agenda-answer")).toHaveCount(i);
  }
  const answer = page.locator(".agenda-answer").last();
  const reply = await answer.getAttribute("id");
  await answer.locator('[id^="link-reply-"]').click();
  await page.locator("#task").fill("Set type");
  await page.locator("#plan").fill("18.12.2026");
  await page.locator("#save-action").click();
  await expect(page.locator("#action-name")).toHaveText("Set type");
  const task = (await page.locator("#action-name").getAttribute("data-id"))!;
  await page.locator("#source-reply").click();
  await expect(page.locator("#" + reply)).toBeFocused();
  await page.locator("#agenda-action-" + task).click();
  await expect(page.locator("#action-name")).toHaveAttribute("data-id", task);
  return { reply, task };
}

test("dated references preserve the exact reply and only unlink the reviewed second meeting", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-reference-"));
  let host = worker(folder);
  try {
    await host.attach(page);
    await begin(page);
    const { task, reply } = await origin(page);
    await page.locator("#new-meeting").click();
    await page.locator("#meeting-date").fill("16.12.2026");
    await enter(page, "#meeting", "Cover");
    await page.locator("#agenda-task").focus();
    await page.locator("#agenda-task").selectOption(task);
    await enter(page, "#add-point", "Which image?");
    await expect(page.locator('[id^="discuss-"]')).toHaveText("Set type");
    const point = await page.locator(".agenda-row").getAttribute("id");
    await page.locator('[id^="discuss-"]').click();
    await page.locator("#week-show").click();
    const links = page.locator(".week-card .planner-link");
    await expect(links.locator("svg")).toHaveCount(2);
    await expect(links).toHaveText(["", ""]);
    await expect(links.first()).toHaveAccessibleName(/^Action item · 18\.12\.2026 · /);
    await expect(links.last()).toHaveAccessibleName(/^Agenda · 16\.12\.2026 · /);
    await links.last().click();
    await expect(page.locator("#" + point)).toBeFocused();
    await page.locator("#week-open").click();
    await links.first().click();
    await expect(page.locator("#" + reply)).toBeFocused();
    await page.locator("#meeting-name").click();
    await enter(page, "#rename", "New cover");
    await expect(page.locator("#meeting-name")).toHaveText("New cover");
    await page.locator("#week-open").click();
    await expect(links.first()).toHaveAttribute("title", /New cover/);
    await page.locator(".week-card .week-title").click({ button: "right" });
    const details = page.locator("dialog .week-info");
    await expect(details).toContainText("Action item · 18.12.2026 · New cover");
    await expect(details).toContainText("Agenda · 16.12.2026 · Cover");
    await details.getByRole("button", { name: /^Remove from meeting · Agenda/ }).click();
    const review = page.getByRole("dialog", { name: "Remove from meeting" });
    await expect(review).toContainText("16.12.2026");
    await review.getByRole("button", { name: "Remove from meeting" }).click();
    await expect(links).toHaveCount(1);
    await page.locator("#close").click();
    await expect(page.locator("#open")).toBeVisible();
    await host.stop();
    host = worker(folder);
    const opened = await page.context().newPage();
    await host.attach(opened);
    await opened.locator("#open").click();
    await opened.locator("#week-open").click();
    await enter(opened, "#week-jump", "18.12.2026");
    await expect(opened.locator(".week-card")).toHaveAttribute("data-id", task);
    await expect(opened.locator(".week-card .planner-link svg")).toBeVisible();
    await expect(opened.locator(".week-card .planner-link")).toHaveAccessibleName(
      /^Action item · 18\.12\.2026 · /,
    );
    await opened.locator(".week-card .planner-link").click();
    await expect(opened.locator("#" + reply)).toBeFocused();
    await expect(opened.locator(".agenda-answer")).toHaveCount(2);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});
