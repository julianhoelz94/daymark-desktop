/** @file Review hidden dependencies and retain exact occurrence identity through offline restarts. */
import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { worker } from "./worker";

/**
 * Prepare a real topic and a Monday assignment in a synthetic repository.
 * @param page - Offline window.
 */
async function begin(page: Page) {
  await page.locator("#create").click();
  await page.locator("#topic").fill("Coastlines");
  await page.locator("#topic").press("Enter");
  await create(page, "Cover");
}

/**
 * Create a single independently scheduled action.
 * @param page - Writable offline window.
 * @param title - Synthetic task name.
 */
async function create(page: Page, title: string) {
  await page.locator("#new-task").click();
  await page.locator("#task").fill(title);
  await page.locator("#plan").fill("31.01.2028");
  await page.locator("#save-action").click();
  await expect(page.locator("#action-name")).toHaveText(title);
}

test("a hidden child survives cancellation and promotion is reversible in one group", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-tree-"));
  const host = worker(folder);
  try {
    await host.attach(page);
    await begin(page);
    await page.locator("#week-show").click();
    const parent = page.locator(".week-card").filter({ has: page.getByText("Cover", { exact: true }) });
    const child = page
      .locator(".week-card")
      .filter({ has: page.getByText("Set type", { exact: true }) });
    await parent.locator(".week-title").click({ button: "right" });
    await page.locator("#menu-flow-child").click();
    await page.locator("#flow-title").fill("Set type");
    await page.locator("#flow-create").click();
    await expect(child).toBeVisible();
    await parent.locator(".week-title").press("Shift+F10");
    await page.locator("#flow-collapse").click();
    await expect(child).toHaveCount(0);
    await parent.locator(".week-complete").click();
    await expect(page.locator(".flow-scope")).toContainText("Set type");
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(parent).toHaveAttribute("data-status", "todo");
    await parent.locator(".week-card-controls > details > summary").click();
    await parent.getByRole("button", { name: "Task info" }).click();
    await expect(page.locator(".week-info")).toContainText("Planned for 31.01.2028");
    await page.locator("#menu-flow-follow").click();
    await page.locator("#flow-title").fill("Send proof");
    await page.locator("#flow-plans").fill("02.02.2028");
    await page.locator("#flow-create").click();
    const follow = page.locator('.week-card[data-day="2028-02-02"]');
    await expect(follow).toContainText("Send proof");
    await parent.locator(".week-title").press("Shift+F10");
    await page.locator("#flow-collapse").click();
    await child.locator(".week-title").click();
    await page.locator("#week-status").selectOption("not_relevant");
    await expect(page.locator("#week-status")).toHaveValue("not_relevant");
    await page.locator("#week-show").click();
    await parent.locator(".week-complete").click();
    await expect(parent).toHaveAttribute("data-status", "completed");
    await expect(child).toHaveAttribute("data-status", "not_relevant");
    await expect(follow).toHaveAttribute("data-status", "todo");
    await parent.locator(".week-title").press("Shift+F10");
    await page.locator("#menu-flow-delete").click();
    await page.getByRole("button", { name: "Promote subtasks to independent tasks" }).click();
    await expect(parent).toHaveCount(0);
    await expect(child.locator(".flow-caption")).toHaveCount(0);
    await page.locator("#timeline-open").press("ControlOrMeta+z");
    await expect(parent).toBeVisible();
    await expect(child).toContainText("Subtask of Cover");
    await expect(follow).toHaveAttribute("data-status", "todo");
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

/**
 * Move the Monday plan onto Tuesday and close only the Monday occurrence.
 * @param page - Window with Monday action selected.
 * @returns Tuesday's stable occurrence ID.
 */
async function overlap(page: Page) {
  await page.locator("#flow-repeat").click();
  await page.locator("#flow-missed").selectOption("all");
  await page.locator("#flow-start-repeat").click();
  await expect(page.locator("#flow-history option")).toHaveCount(2);
  await page.locator("#week-show").click();
  const monday = page.locator('.week-card[data-day="2028-01-31"]');
  const tuesday = page.locator('.week-card[data-day="2028-02-01"]');
  const moved = await monday.getAttribute("data-occurrence");
  const kept = await tuesday.getAttribute("data-occurrence");
  expect(moved).not.toEqual(kept);
  await monday.locator(".week-pick").click();
  await page.locator("#week-card-date").fill("01.02.2028");
  await page.locator("#week-card-date").press("Enter");
  await expect(tuesday).toHaveCount(2);
  const closed = page.locator('.week-card[data-occurrence="' + moved + '"]');
  await closed.locator(".week-complete").click();
  await expect(closed).toHaveAttribute("data-status", "completed");
  return kept;
}

/**
 * Retire one moved weekly instance, cancel a delete and then deliberately end the series.
 * @param page - Active offline window.
 */
async function weekly(page: Page) {
  await create(page, "Print check");
  await page.locator("#flow-repeat").click();
  await page.locator("#flow-frequency").selectOption("weekly");
  await page.locator("#flow-start-repeat").click();
  await expect(page.locator("#flow-history option")).toHaveCount(1);
  await page.locator("#move-to").fill("03.02.2028");
  await page.locator("#move-to").press("Enter");
  await expect(page.locator("#planned-days")).toHaveText("03.02.2028");
  await page.locator("#week-status").selectOption("not_relevant");
  await page.getByRole("button", { name: "Only this occurrence" }).click();
  await expect(page.locator("#flow-history option")).toHaveCount(2);
  await page.locator("#flow-history").selectOption({ index: 1 });
  await expect(page.locator("#planned-days")).toHaveText("07.02.2028");
  await page.locator("#week-delete").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#flow-history option")).toHaveCount(2);
  await page.locator("#week-delete").click();
  await page.getByRole("button", { name: "End series", exact: true }).click();
  await expect(page.locator("#flow-history option")).toHaveCount(1);
  await expect(page.locator("#flow-history option")).toHaveText("31.01.2028 · Not relevant");
}

test("distinct daily assignments and ending a weekly series survive an offline restart", async ({
  browser,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-series-"));
  let host = worker(folder);
  try {
    const first = await browser.newPage({ offline: true, timezoneId: "Europe/Berlin" });
    await first.clock.setFixedTime(new Date("2028-02-01T10:00:00Z"));
    await host.attach(first);
    await begin(first);
    const kept = await overlap(first);
    await weekly(first);
    await first.close();
    await host.stop();
    host = worker(folder);
    const next = await browser.newPage({ offline: true, timezoneId: "Europe/Berlin" });
    await next.clock.setFixedTime(new Date("2028-02-01T14:00:00Z"));
    await host.attach(next);
    await next.locator("#open").click();
    await expect(next.locator("#week-open")).toBeVisible();
    await next.locator("#week-open").click();
    const tuesday = next.locator('.week-card[data-day="2028-02-01"]');
    await expect(tuesday).toHaveCount(2);
    await expect(next.locator('.week-card[data-occurrence="' + kept + '"]')).toHaveAttribute(
      "data-status",
      "todo",
    );
    await expect(next.locator('.week-card[data-day="2028-02-03"]')).toHaveAttribute(
      "data-status",
      "not_relevant",
    );
    await next.locator("#week-next").click();
    await expect(next.locator(".week-card")).toHaveCount(0);
    await next.locator("#timeline-open").click();
    await expect(next.locator("dialog.timeline")).toContainText("taskflow");
    await next.close();
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("skipping a recurring parent keeps the linked child while ending it reviews the hierarchy", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-skip-parent-"));
  const host = worker(folder);
  try {
    await page.clock.setFixedTime(new Date(2028, 0, 31, 12));
    await host.attach(page);
    await begin(page);
    await page.locator("#flow-repeat").click();
    await page.locator("#flow-start-repeat").click();
    await expect(page.locator("#flow-history option")).toHaveCount(1);
    await page.locator("#flow-child").click();
    await page.locator("#flow-title").fill("Proof");
    await page.locator("#flow-create").click();
    await expect(page.locator("#week-edit .flow-actions summary")).toContainText("0/1");
    await page.locator("#week-show").click();
    const parent = page.locator(".week-card").filter({ has: page.getByText("Cover", { exact: true }) });
    const child = page.locator(".week-card").filter({ has: page.getByText("Proof", { exact: true }) });
    const original = await parent.getAttribute("data-occurrence");
    const kept = await child.getAttribute("data-occurrence");
    await parent.locator(".week-title").press("Shift+F10");
    await page.locator("#menu-flow-delete").click();
    await page.getByRole("button", { name: "Only this occurrence" }).click();
    await expect(parent).toHaveAttribute("data-day", "2028-02-01");
    await expect(child).toHaveAttribute("data-occurrence", kept!);
    await expect(child).toHaveAttribute("data-day", "2028-01-31");
    await expect(child).toContainText("Subtask of Cover");
    await page.locator("#timeline-open").press("ControlOrMeta+z");
    await expect(parent).toHaveAttribute("data-occurrence", original!);
    await parent.locator(".week-title").press("Shift+F10");
    await page.locator("#menu-flow-delete").click();
    await page.getByRole("button", { name: "End series", exact: true }).click();
    await page.getByRole("button", { name: "Promote subtasks to independent tasks" }).click();
    await expect(parent).toHaveCount(0);
    await expect(child.locator(".flow-caption")).toHaveCount(0);
    await page.locator("#timeline-open").press("ControlOrMeta+z");
    await expect(parent).toHaveAttribute("data-occurrence", original!);
    await expect(child).toHaveAttribute("data-occurrence", kept!);
    await expect(child).toContainText("Subtask of Cover");
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});
