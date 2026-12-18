/** @file Exercise local inline links through the real keyboard editor and disposable Rust service. */
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);

test("keyboard references survive a rename and return to the same note after restart", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-references-"));
  let host = worker(folder);
  const target = "Binding " + seed;
  const source = "Planning " + seed;
  const renamed = "Binding revised " + seed;
  try {
    await host.attach(page);
    await page.locator("#create").press("Enter");
    await expect(page.locator("#topic")).toBeFocused();
    await page.keyboard.insertText("Studio " + seed);
    await page.keyboard.press("Enter");
    await expect(page.locator("#meeting")).toBeFocused();
    await page.keyboard.insertText(target);
    await page.keyboard.press("Enter");
    await expect(page.locator("#add-point")).toBeFocused();
    const id = await page.locator("#meeting-name").getAttribute("data-id");
    await page.locator("#new-meeting").press("Enter");
    await expect(page.locator("#meeting")).toBeFocused();
    await page.keyboard.insertText(source);
    await page.keyboard.press("Enter");
    await expect(page.locator("#add-point")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+2");
    const note = page.locator("#meeting-note");
    await expect(note).toBeFocused();
    await page.keyboard.insertText("paper@example.org · @");
    await expect(page.locator("#mention-options")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(note).toBeFocused();
    await expect(note).toHaveValue("paper@example.org · @");
    await page.keyboard.insertText(" · @" + target);
    await expect(
      page.locator("#mention-options [role=option]").filter({ hasText: target }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(note).toBeFocused();
    await page.keyboard.press("Enter");
    const link = page.locator("#note-body .mention-link");
    await expect(link).toHaveText("@" + target);
    await link.press("Enter");
    await expect(page.locator("#meeting-name")).toHaveAttribute("data-id", id!);
    await page.locator("#meeting-name").press("Enter");
    await expect(page.locator("#rename")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(renamed);
    await page.keyboard.press("Enter");
    await expect(page.locator("#meeting-name")).toHaveText(renamed);
    await host.stop(true);
    await page.close();

    host = worker(folder);
    const next = await page.context().newPage();
    await host.attach(next);
    await next.locator("#open").press("Enter");
    await next.locator("#meetings button").filter({ hasText: renamed }).press("Enter");
    const backlinks = next.locator("#meeting-view .mention-backlinks");
    await backlinks.locator("summary").press("Enter");
    await expect(backlinks.locator("button")).toContainText(source);
    await backlinks.locator("button").press("Enter");
    await expect(next.locator("#meeting-name")).toHaveText(source);
    await expect(next.locator("#note-body")).toBeFocused();
    await expect(next.locator("#note-body")).toHaveText("paper@example.org · @ · @" + renamed);
    await next.locator("#note-body .mention-link").press("Enter");
    await expect(next.locator("#meeting-name")).toHaveAttribute("data-id", id!);
  } finally {
    await host.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});
