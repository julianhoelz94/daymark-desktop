/** @file Reopen a filtered report and read a synthetic scope using only standard Node APIs. */
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { worker } from "./worker";
import type { Workspace } from "../../native-ui/bridge";

/** Keep test-only seeding on the same validated production command path.
 * @param page - Bound test window.
 * @param request - Command or file action.
 * @returns Committed projection.
 */
async function send(page: Page, request: object) {
  const response = await page.evaluate(
    async (r) =>
      (
        window as unknown as {
          requestFromWindow: (v: object) => Promise<{ data: Workspace; error?: string }>;
        }
      ).requestFromWindow(r),
    request,
  );
  expect(response.error).toBeUndefined();
  return response.data;
}

/** One task, two days, an independent deadline, a duplicate filename and a real reported zero.
 * @param page - Empty picker.
 * @param name - Unique task suffix.
 */
async function seed(page: Page, name: string) {
  let data = await send(page, { kind: "create" });
  /** Issue one committed change. @param operation - Host intent. */
  async function change(operation: object) {
    data = await send(page, {
      kind: "execute",
      command: { version: 1, mutationId: randomUUID(), expectedRevision: data.revision, ...operation },
    });
  }
  await change({ kind: "topic", title: "Studio" });
  const topicId = data.topics[0].id;
  await change({
    kind: "capture",
    meeting: "冬 · Proof",
    topicId,
    point: { text: "Colour?", reply: "Blue" },
    action: { title: "=SUM(1,2)\n" + name, planned: ["2024-01-02", "2024-01-03"], due: "2024-01-04" },
  });
  await change({
    kind: "workflow",
    feature: "timebook",
    edit: { kind: "report", day: "2024-01-02", minutes: 0 },
  });
  const items = ["α", "β"].map((value) => ({
    kind: "file",
    filename: "Proof.jpg",
    mime: "application/octet-stream",
    title: "Image",
    payload: Buffer.from(value).toString("base64"),
  }));
  await change({
    kind: "workflow",
    feature: "resources",
    edit: { kind: "add", topicId, items, target: { kind: "meeting", id: data.meetings[0].id } },
  });
  await send(page, { kind: "close" });
  await page.locator("#open").click();
}

/** Open an actual menu item.
 * @param page - Current window.
 * @param id - Stable file menu command.
 */
async function menu(page: Page, id: string) {
  await page.locator("#file-options").click();
  await page.locator("#" + id).click();
}

/** Use no application code or active repository while validating the copy.
 * @param folder - Disposable source.
 * @param other - Empty offline destination.
 * @param name - Expected task key in the text.
 */
function check(folder: string, other: string, name: string) {
  const directory = readdirSync(folder).find((n) => /^Daymark-[a-f0-9-]+$/.test(n))!;
  cpSync(join(folder, directory), other, { recursive: true });
  const result = execFileSync(process.execPath, ["scripts/verify-export.mjs", other], {
    encoding: "utf8",
  });
  expect(JSON.parse(result)).toMatchObject({ resources: 2, meetings: 1, tasks: 1, hours: 1 });
  const records = JSON.parse(readFileSync(join(other, "records.json"), "utf8"));
  expect(records.tasks[0].title).toContain(name);
  expect(records.links[0].taskId).toBe(records.tasks[0].id);
  expect(
    records.resources.map((r: { path: string }) => readFileSync(join(other, r.path), "utf8")),
  ).toEqual(["α", "β"]);
  const meeting = readFileSync(join(other, records.meetings[0].path), "utf8");
  expect(meeting).toContain("冬");
  expect(meeting).toContain(records.tasks[0].path);
  expect(records.hours).toEqual({ "2024-01-02": 0 });
}

test("reports, grouped activity and independent export survive an offline restart", async ({
  page,
  context,
}, info) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-export-"));
  const other = mkdtempSync(join(tmpdir(), "daymark-independent-"));
  const name = randomUUID().slice(0, 8);
  let host = worker(folder);
  try {
    await host.attach(page);
    await seed(page, name);
    await menu(page, "reports-open");
    await expect(page.locator(".report-card")).toHaveCount(1);
    await expect(page.locator(".report-results")).toContainText("Reported 0 min");
    await page.getByLabel("Cards", { exact: true }).selectOption("compact");
    await page.getByLabel("Appearance").selectOption("dark");
    await page.getByLabel("Report name").fill(name);
    await page.getByRole("button", { name: "Save report", exact: true }).click();
    await expect(page.getByLabel("Saved reports")).toHaveValue(name);
    await page.keyboard.press("Escape");
    await page.locator("#file-options").press("Enter");
    for (let i = 0; i < 7; i++) await page.locator("#version").press("Enter");
    await page.getByRole("button", { name: "Local diagnostics" }).click();
    await expect(page.locator(".reports pre")).not.toContainText(name);
    await page.getByRole("button", { name: "Simulate offline conflict" }).click();
    await page.getByRole("button", { name: "Queue test deadline" }).click();
    await page.getByRole("button", { name: "Export diagnostic summary…" }).click();
    await expect(page.locator("#status")).toContainText("exported");
    const diagnostic = readFileSync(join(folder, "diagnostic.json"), "utf8");
    expect(diagnostic).not.toContain(name);
    expect(diagnostic).toContain("startupMs");
    await page.locator("#close").click();
    await expect(page.locator("#open")).toBeVisible();
    await host.stop();
    host = worker(folder);
    const second = await context.newPage();
    await host.attach(second);
    await second.locator("#open").click();
    await expect(second.locator("#status")).not.toContainText("draft is damaged");
    await menu(second, "reports-open");
    await expect(second.getByText("Local diagnostics")).toHaveCount(0);
    await expect(second.locator("#status")).not.toContainText("draft is damaged");
    await second.getByLabel("Saved reports").selectOption(name);
    await expect(second.locator(".report-results")).toHaveAttribute("data-theme", "dark");
    await expect(second.locator(".report-card")).toContainText(name);
    await second.setViewportSize({ width: 640, height: 420 });
    expect(await second.locator(".reports").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
    await second.setViewportSize({ width: 1280, height: 720 });
    await second.screenshot({ path: info.outputPath("reports.png") });
    await second.locator(".report-card").click();
    await expect(second.locator("#action-name")).toContainText(name);
    await menu(second, "activity-open");
    await expect(second.locator(".activity-row")).toHaveCount(4);
    await second.keyboard.press("Escape");
    await menu(second, "export-open");
    await second.locator("#export-folder").click();
    await expect(second.locator(".portable")).toContainText("external references");
    await second.locator("#export-write").click();
    await expect(second.locator("#status")).toContainText("Exported");
    await second.locator("#close").click();
    await expect(second.locator("#open")).toBeVisible();
    check(folder, other, name);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});
