/** @file Exercise the combined Week layout with a fictional editorial design studio. */
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const cover = "Set type on the harbour photo";
const meetingTitle = "Coastlines cover review";
const notes = [
  "The warm white paper softens the blues in the water. Keep the sky clear of cover lines.",
  "Mara will bring a folded sample to Friday’s press check.",
];
const decision = "Run the harbour photograph full bleed with the masthead in dark navy.";
// Day numbers start at Monday. Omission leaves a task in Unscheduled.
const studio: [topic: string, tasks: [title: string, plan?: number, due?: number][]][] = [
  ["Coastlines", [[cover, 0, 2], ["Proof the foldout map", 3], ["Check image credits"]]],
  [
    "Sable Press",
    [["Refine the book jacket", 1], ["Send files to the printer", 4, 6], ["Sketch a series mark"]],
  ],
  [
    "Studio",
    [
      ["Review print estimates", 0],
      ["Order paper samples", 2],
      ["Photograph new prints", 5],
    ],
  ],
];

/**
 * Save two fictional questions before creating the first task from the reply.
 * @param page - Active topic with a blank meeting.
 */
async function meeting(page: Page) {
  await page.locator("#meeting").fill(meetingTitle);
  await page.locator("#meeting").press("Enter");
  const point = page.locator("#add-point");
  await point.fill("Which photograph belongs on the cover?");
  await point.press("Enter");
  const reply = page.locator(".agenda-response");
  await reply.fill("Use the harbour at low tide. The pale sky leaves room for the masthead.");
  await reply.press("Enter");
  await expect(page.locator("#saved-reply")).toContainText("harbour at low tide");
  await page.locator("#compose-point").click();
  await point.fill("Can we print the map on the inside fold?");
  await point.press("Enter");
  await expect(page.locator(".agenda-row")).toHaveCount(2);
  await page.locator("#compose-note").click();
  const note = page.locator("#meeting-note");
  await note.fill(notes[0]);
  await note.press("Shift+Enter");
  await page.keyboard.insertText(notes[1]);
  await note.press("Enter");
  await expect(page.locator("#meeting-decision")).toBeFocused();
  await page.keyboard.insertText(decision);
  await page.keyboard.press("Enter");
  await expect(page.locator("#decision-body")).toHaveText(decision);
  await page.locator('[id^="link-reply-"]').click();
}

/**
 * Use local calendar days so the demo always opens on the displayed week.
 * @param page - Offline window with a fresh repository.
 */
async function populate(page: Page) {
  const days = await page.evaluate(() => {
    const monday = new Date();
    monday.setHours(12, 0, 0, 0);
    monday.setDate(monday.getDate() + 1 - (monday.getDay() || 7));
    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(monday);
      date.setDate(monday.getDate() + i);
      return date.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
    });
  });
  for (const [topic, tasks] of studio) {
    await page.locator("#topic").waitFor({ state: "attached" });
    if (await page.locator("#topic").isHidden()) await page.locator("#topic-new").click();
    await page.locator("#topic").fill(topic);
    await page.locator("#topic").press("Enter");
    await expect(page.locator("#topics option:checked")).toHaveText(topic);
    for (const [title, plan, due] of tasks) {
      if (title === cover) await meeting(page);
      else await page.locator("#new-task").click();
      await page.locator("#task").fill(title);
      if (plan !== undefined) await page.locator("#plan").fill(days[plan]);
      if (due !== undefined) await page.locator("#deadline").fill(days[due]);
      await page.locator("#save-action").click();
      await expect(page.locator("#action-name")).toHaveText(title);
    }
  }
  await page.locator("#topics").selectOption("*");
  await page.locator("#meetings button").click();
  await expect(page.locator("#meeting-name")).toHaveText(meetingTitle);
  await expect(page.locator("#note-body")).toHaveText(notes.join("\n"));
  await expect(page.locator("#decision-body")).toHaveText(decision);
  await expect(page.locator("#saved-reply")).toContainText("harbour at low tide");
  await expect(page.locator("#awaiting-summary")).toHaveText("1 awaiting a reply");
}

/**
 * Check the single tab row and keep the last sample meeting above the month.
 * @param page - Offline window at default text size.
 * @param width - Tested viewport width.
 */
async function checkSidebar(page: Page, width: number) {
  const strip = (await page.locator(".toolbar").boundingBox())!;
  expect(strip.height).toBe(30);
  expect((await page.locator(".tab-active").boundingBox())!.height).toBe(30);
  if (await page.locator("#week").isVisible()) {
    const grid = (await page.locator("#week-grid").boundingBox())!;
    const week = (await page.locator("#week").boundingBox())!;
    expect(grid.x - week.x).toBe(12);
    expect(week.width - grid.width).toBe(24);
    const column = page.locator(".week-column").first();
    await expect(column).toHaveCSS("border-left-width", "0px");
    const adjacent = page.locator(".week-column").nth(1);
    const divider = await adjacent.evaluate((day) => {
      const style = getComputedStyle(day, "::before");
      const left = day.getBoundingClientRect().left + parseFloat(style.insetInlineStart);
      return { left, width: parseFloat(style.borderInlineStartWidth) };
    });
    expect(divider.width).toBe(1);
    await expect(adjacent.locator(".week-dayhead")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    const day = (await column.locator(".week-dayname").boundingBox())!;
    expect(day.x - grid.x).toBeLessThan(12);
    await expect(page.locator(".week-column[aria-current] .week-numeral")).toHaveCSS(
      "border-radius",
      "50%",
    );
    await expect(page.locator("#search-shortcut")).toBeVisible();
    await expect(page.locator(".week-counts")).toContainText("This week · 9 total");
    const card = page.locator(".week-card").first();
    await expect(page.locator("#sidebar")).toHaveCSS("background-color", "rgb(243, 244, 246)");
    for (const event of [card, page.locator(".week-stack button").first()]) {
      await expect(event).toHaveCSS("border-radius", "5px");
      await expect(event).toHaveCSS("background-image", "none");
      const accent = await event.evaluate((node) => {
        const style = getComputedStyle(node, "::before");
        return [
          style.borderInlineStart,
          style.borderRadius,
          style.insetInlineStart,
          style.top,
          style.bottom,
        ];
      });
      expect(accent).toEqual(["2px solid rgb(0, 122, 255)", "5px", "0px", "0px", "0px"]);
      await expect(event).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    const columns = page.locator(".week-column");
    await expect(columns.nth(4)).not.toHaveCSS("background-color", "rgb(248, 249, 251)");
    for (const weekend of [columns.nth(5), columns.nth(6)]) {
      await expect(weekend).toHaveCSS("background-color", "rgb(248, 249, 251)");
      await expect(weekend.locator(".week-dayhead")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    }
    const icons = page.locator(".week-card .planner-link");
    await expect(icons).toHaveCount(2);
    for (const control of [card.locator(".week-complete"), ...(await icons.all())]) {
      await expect(control.locator("svg")).toBeVisible();
      await expect(control).toHaveCSS("width", "24px");
      await expect(control).toHaveCSS("height", "24px");
    }
    await expect(card.locator(".week-complete svg")).toHaveCSS("width", "13px");
    const first = (await card.boundingBox())!;
    const second = (await adjacent.locator(".week-card").first().boundingBox())!;
    expect(divider.left - first.x - first.width).toBeCloseTo(4, 1);
    expect(second.x - divider.left - divider.width).toBeCloseTo(4, 1);
    const following = page.locator(".week-card + .week-card").first();
    const gap = await following.evaluate(
      (row) =>
        row.getBoundingClientRect().top - row.previousElementSibling!.getBoundingClientRect().bottom,
    );
    expect(gap).toBeCloseTo(4, 1);
    const last = await page
      .locator(".week-card")
      .evaluateAll((items) => Math.max(...items.map((item) => item.getBoundingClientRect().bottom)));
    const section = (await page.locator(".week-loose").boundingBox())!;
    expect(section.y - last).toBeLessThan(42);
    expect(section.y).toBeGreaterThan(last);
    await expect(page.locator("#week-heading")).toHaveCSS("font-size", "20px");
    const title = (await card.locator(".week-title").boundingBox())!;
    expect(title.x - first.x).toBe(24);
    expect(title.width).toBeGreaterThan(width === 900 ? 135 : 120);
    expect(first.height).toBeLessThan(72);
    const heading = (await page.locator("#week-heading").boundingBox())!;
    const label = (await page.locator(".week-number").boundingBox())!;
    expect(label.y).toBeLessThan(heading.y + heading.height);
    const navigation = (await page.locator("#week-today").boundingBox())!;
    expect(navigation.y).toBeLessThan(heading.y + heading.height);
    expect(grid.y - week.y).toBeLessThan(50);
  }
  expect((await page.locator("#tabs").boundingBox())!.height).toBe(strip.height);
  const month = (await page.locator("#month").boundingBox())!;
  const last = (await page.locator("#meetings button").last().boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(month.y + 1);
  await expect(page.locator("#month")).toBeInViewport({ ratio: 1 });
}

/**
 * Allow the calendar's own scrolling region while keeping the page within the viewport.
 * @param page - Committed meeting or calendar.
 * @param info - Private local output directory for opt-in captures.
 * @param name - Screenshot filename.
 * @param width - Viewport width in CSS pixels.
 * @param height - Viewport height in CSS pixels.
 */
async function checkLayout(page: Page, info: TestInfo, name: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  for (const size of ["100%", "200%"]) {
    const fits = await page.evaluate(async (fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      await document.fonts.ready;
      window.scrollTo(0, 0);
      return root.scrollWidth <= root.clientWidth + 1;
    }, size);
    expect(fits, name + " at " + size).toBe(true);
    if (size === "100%") {
      await checkSidebar(page, width);
      await page.mouse.move(0, 0);
      if (process.env.DAYMARK_CAPTURE_PILOT === "1")
        await page.screenshot({ path: info.outputPath(name) });
    }
  }
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
}

/**
 * Check visibility and keyboard return after the board is rebuilt under a filter.
 * @param page - Combined Week with the original synthetic records.
 * @param info - Private local output directory for opt-in captures.
 */
async function checkWeekControls(page: Page, info: TestInfo) {
  const filters = page.locator("#week-filters");
  const panel = page.locator(".week-filter-panel");
  await expect(panel).toBeHidden();
  await filters.press("Enter");
  await expect(panel).toBeInViewport({ ratio: 1 });
  if (process.env.DAYMARK_CAPTURE_PILOT === "1")
    await page.screenshot({ path: info.outputPath("studio-filters.png") });
  await page.locator("#week-workdays").check();
  await expect(filters).toBeFocused();
  await expect(page.locator(".week-column")).toHaveCount(5);
  await expect(page.locator(".week-hidden")).toContainText("Hidden on weekends · 2");
  await filters.click();
  await page.locator("#week-workdays").uncheck();
  await expect(page.locator(".week-column")).toHaveCount(7);
  await filters.click();
  await page.locator("#flow-show-closed").uncheck();
  await expect(filters).toBeFocused();
  await filters.click();
  await page.locator("#flow-show-closed").check();
  const task = page.locator(".week-title").first();
  await task.click({ button: "right" });
  const context = page.locator(".week-context");
  await expect(context).toBeInViewport({ ratio: 1 });
  await expect(context).toContainText("Planned for 14.12.2026");
  await expect(context).toContainText("Due 16.12.2026");
  if (process.env.DAYMARK_CAPTURE_PILOT === "1")
    await page.screenshot({ path: info.outputPath("studio-context.png") });
  await page.keyboard.press("Escape");
  await expect(context).toHaveCount(0);
  await page.locator(".week-title").last().press("Shift+F10");
  await expect(context).toBeInViewport({ ratio: 1 });
  await page.mouse.click(10, 10);
  await expect(context).toHaveCount(0);
  await page.locator("#week-next").click();
  await expect(page.locator(".week-card")).toHaveCount(0);
  await filters.click();
  await expect(panel).toBeInViewport({ ratio: 1 });
  await filters.press("Escape");
  await expect(filters).toBeFocused();
  await page.locator("#week-today").click();
  await expect(page.locator(".week-title")).toHaveCount(9);
  await page.locator("#week-heading").focus();
}

/** Recolor a topic in the combined week while preserving task identity and dates.
 * @param page - Combined Week with the original synthetic records.
 * @param info - Private local output directory for opt-in captures.
 */
async function recolor(page: Page, info: TestInfo) {
  const dot = page.getByRole("button", { name: "Change color for Coastlines" });
  const cards = page.locator(".week-card, .week-stack button").filter({ hasText: "Coastlines" });
  /** Read the visible schedule. @returns The occurrence and day of every matching event. */
  const values = () =>
    cards.evaluateAll((items) =>
      items.map((node) => [node.getAttribute("data-occurrence"), node.getAttribute("data-day")]),
    );
  const locations = await values();
  expect(locations).toHaveLength(4);
  await dot.click();
  const palette = page.locator(".color-dialog");
  await expect(palette.locator("button[data-color]")).toHaveCount(7);
  await expect(palette.locator('[data-color="#007AFF"]')).toBeFocused();
  if (process.env.DAYMARK_CAPTURE_PILOT === "1")
    await page.screenshot({ path: info.outputPath("studio-colors.png") });
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(dot).toBeFocused();
  await expect(page.locator(".week-counts")).toContainText("All topics");
  expect(await values()).toEqual(locations);
  for (const card of await cards.all()) await expect(card).toHaveCSS("--topic", "#00A99D");
  await expect(page.locator(".week-card").filter({ hasText: "Sable Press" }).first()).toHaveCSS(
    "--topic",
    "#FF3B30",
  );
}

test("studio meetings and combined week fit at desktop widths and double text size", async ({
  page,
}, info) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-studio-"));
  const host = worker(folder);
  try {
    await page.clock.setFixedTime(new Date("2026-12-18T12:00:00Z"));
    await host.attach(page);
    await page.locator("#create").click();
    await populate(page);
    await checkLayout(page, info, "studio-meeting.png", 1366, 850);
    await checkLayout(page, info, "studio-meeting-narrow.png", 900, 700);
    await page.setViewportSize({ width: 1366, height: 850 });
    await page.locator("#tab-new").click();
    await expect(page.locator("#tab-close")).toBeVisible();
    await page.locator("#week-open").click();
    await expect(page.locator(".week-counts")).toContainText("All topics");
    await expect(page.locator(".week-title")).toHaveCount(9);
    await expect(page.locator("#sync-state")).toHaveAttribute("data-state", "syncLocal");
    await expect(page.locator(".info")).toHaveCSS("height", "0px");
    await expect(page.locator("#sidebar > :last-child")).toHaveId("month");
    await expect(page.locator("#file-name")).toBeHidden();
    await page.locator("#file-options").press("Enter");
    await expect(page.locator("#file-name")).toBeVisible();
    await expect(page.locator("#revision")).toBeVisible();
    await expect(page.locator("#version")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#version")).toBeHidden();
    await expect(page.locator(".week-card[data-role=due]")).toHaveCount(2);
    await expect(page.locator(".week-unassigned button")).toHaveCount(2);
    for (const [topic, tasks] of studio) {
      for (const [title, day] of tasks) {
        if (day === undefined) continue;
        const card = page
          .locator(".week-column")
          .nth(day)
          .locator(".week-card")
          .filter({ hasText: title });
        await expect(card.locator(".week-title")).toBeVisible();
        await expect(card.locator(".week-topic")).toHaveText(topic);
      }
    }
    await expect(page.locator("#week-next-monday")).toBeHidden();
    await expect(page.locator(".week-deadline")).toHaveCount(2);
    await expect(page.locator(".week-scroll")).toBeHidden();
    await checkLayout(page, info, "studio-week.png", 1366, 850);
    await expect(page.locator(".week-column").last()).toBeInViewport({ ratio: 0.99 });
    await checkWeekControls(page, info);
    await checkLayout(page, info, "studio-narrow.png", 900, 700);
    await expect(page.locator(".week-column").nth(3)).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator(".week-selected")).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator("#week-range")).toHaveText("Wed 16 – Sat 19");
    await page.locator("#week-later").click();
    await expect(page.locator("#week-range")).toHaveText("Thu 17 – Sun 20");
    await expect(page.locator(".week-column").last()).toBeInViewport();
    await page.locator("#week-earlier").click();
    await expect(page.locator("#week-range")).toHaveText("Mon 14 – Thu 17");
    await expect(page.locator(".week-column").first()).toBeInViewport();
    expect((await page.locator("#week-grid").boundingBox())!.y).toBeLessThan(220);
    expect((await page.locator(".week-card").first().boundingBox())!.width).toBeGreaterThan(145);
    await recolor(page, info);
    await changeMonth(page);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

/**
 * Confirm a month jump opens the intended date in the active tab and the sidebar can
 * give its full width to the board without losing the meeting.
 * @param page - Narrow window containing a meeting tab and the combined calendar.
 */
async function changeMonth(page: Page) {
  const selected = page.locator("#month [aria-pressed=true]");
  const start = (await selected.getAttribute("data-date"))!;
  await selected.press("PageDown");
  const target = page.locator("#month .fm-date:focus");
  const date = (await target.getAttribute("data-date"))!;
  expect(date.slice(0, 7)).not.toBe(start.slice(0, 7));
  await target.press("Enter");
  await expect(page.locator(".week-selected")).toHaveAttribute("data-day", date);
  await expect(selected).toHaveAttribute("data-date", date);
  await expect(page.locator(".week-selected .week-select")).toBeFocused();
  await expect(page.locator(".week-selected")).toBeInViewport({ ratio: 0.99 });
  const grid = page.locator("#week-grid");
  const width = (await grid.boundingBox())!.width;
  await page.locator("#toggle-sidebar").click();
  await expect(page.locator("#sidebar")).toBeHidden();
  expect((await grid.boundingBox())!.width).toBeGreaterThan(width + 190);
  await page.keyboard.press("Control+k");
  await expect(page.locator("#command-query")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#sidebar")).toBeHidden();
  await expect(page.locator("#toggle-sidebar")).toBeFocused();
  await page.locator("#tabs .tab-title").first().click();
  await expect(page.locator("#meeting-name")).toHaveText(meetingTitle);
  await expect(page.locator("#decision-body")).toHaveText(decision);
}
