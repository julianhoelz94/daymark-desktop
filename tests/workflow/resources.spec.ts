/** @file Offline paste, attachment reuse and exact copied content after independent restore. */
import { expect, test, type Page, type Locator } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

/**
 * Dispatch a native paste gesture with multiple synthetic flavors. No system clipboard is read.
 * @param where - Paste target.
 * @param fields - Literal representations keyed by MIME type.
 * @returns Whether the application consumed the data.
 */
async function paste(where: Locator, fields: Record<string, string>): Promise<boolean> {
  return where.evaluate((el, values) => {
    const data = new DataTransfer();
    for (const [type, raw] of Object.entries(values)) data.setData(type, raw);
    return !el.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, fields);
}

/**
 * Apply writes only to an empty local destination. Preserve all browser-created blob bytes.
 * @param page - Restored offline workspace.
 */
async function blankClipboard(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value;
        },
        write: async (items: ClipboardItem[]) => {
          const item = items[0];
          if (item.types.includes("image/png")) {
            const bytes = await (await item.getType("image/png")).arrayBuffer();
            document.body.dataset.copied = btoa(String.fromCharCode(...new Uint8Array(bytes)));
            return;
          }
          const file = await item.getType("web application/x-daymark-file");
          document.body.dataset.copied = await file.text();
        },
      },
    });
  });
}

/**
 * Create a meeting with ordinary editor paste followed by five library entries.
 * @param page - New empty repository.
 * @param seed - Generated synthetic name.
 * @param url - Literal test address, never opened.
 * @param table - Spreadsheet clipboard text.
 * @param bytes - Raw binary file payload.
 * @returns Generated PNG as a base64 reference.
 */
async function capture(
  page: Page,
  seed: string,
  url: string,
  table: string,
  bytes: number[],
): Promise<string> {
  await page.locator("#create").click();
  await page.locator("#topic").fill(seed);
  await page.locator("#topic").press("Enter");
  await page.locator("#meeting").fill("Proof " + seed);
  await page.locator("#meeting").press("Enter");
  await page.locator("#add-point").fill("Paper?");
  await page.locator("#add-point").press("Enter");
  const reply = page.locator(".agenda-response");
  expect(await paste(reply, { "text/plain": "Use warm paper" })).toBe(false);
  await reply.fill("Use warm paper");
  await reply.press("Enter");
  await expect(page.locator("#saved-reply")).toHaveText("Use warm paper");
  await page.locator("#resources-meeting").click();
  const list = page.locator(".resources-item");
  await expect(list).toHaveCount(0);
  const target = page.locator("#resources-paste");
  expect(
    await paste(target, {
      "text/plain": "Label",
      "text/html": '<a href="' + url + '"><b>Label</b><script>window.pasted=true</script></a>',
    }),
  ).toBe(true);
  await expect(list).toHaveCount(1);
  await expect(list.locator("strong")).toHaveText("Label");
  expect(
    await paste(target, {
      "text/plain": table,
      "text/html": "<table><tr><td>different</td></tr></table>",
    }),
  ).toBe(true);
  await expect(list).toHaveCount(2);
  expect(
    await paste(target, {
      "text/plain": "A B",
      "text/html": "<table><tr><td>A</td><td></td><td>B</td></tr></table>",
    }),
  ).toBe(true);
  await expect(list).toHaveCount(3);
  const image = await target.evaluate(async (button, payload) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 30;
    canvas.getContext("2d")!.fillText(payload.join(""), 0, 12);
    const png = await new Promise<Blob>((resolve) =>
      canvas.toBlob((blob) => resolve(blob!), "image/png"),
    );

    const data = new DataTransfer();
    data.items.add(
      new File([new Uint8Array(payload)], "試作.bin", { type: "application/octet-stream" }),
    );
    data.items.add(new File([png], "Pixel.png", { type: "image/png" }));
    button.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
    );
    return btoa(String.fromCharCode(...new Uint8Array(await png.arrayBuffer())));
  }, bytes);
  await expect(list).toHaveCount(5);
  await expect(page.getByRole("button", { name: "Detach", exact: true })).toHaveCount(5);
  await list.filter({ hasText: "試作.bin" }).getByText("Detach").click();
  await expect(page.getByRole("button", { name: "Detach", exact: true })).toHaveCount(4);
  await page.keyboard.press("Escape");
  await page.locator("#file-options").click();
  await page.locator("#backup").click();
  await expect(page.locator("#status")).toContainText("Verified revision");
  return image;
}

/**
 * Check each exact representation through the same buttons after a real Rust backup restore.
 * @param page - Independent restored window.
 * @param url - Stored bookmark.
 * @param table - Expected cell values.
 * @param body - Binary original.
 * @param image - Original PNG bytes.
 */
async function verify(
  page: Page,
  url: string,
  table: string,
  body: Buffer,
  image: string,
): Promise<void> {
  await blankClipboard(page);
  await page.locator("#resources-open").click();
  const rows = page.locator(".resources-item");
  await expect(rows).toHaveCount(5);
  for (const [title, expected] of [
    ["Label", url],
    ["cells", table],
    ["A B", "A\t\tB"],
    ["Pixel.png", image],
  ]) {
    await rows.filter({ hasText: title }).getByText("Copy", { exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", expected);
  }
  await rows.filter({ hasText: "試作.bin" }).getByText("Copy", { exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", /payload/);
  const file = JSON.parse((await page.locator("body").getAttribute("data-copied"))!);
  expect(file.filename).toBe("試作.bin");
  expect(Buffer.from(file.payload, "base64")).toEqual(body);
}

test("restore pasted resources offline and copy exact labels, cells and binary bytes", async ({
  page,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-resources-"));
  const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID();
  const url = "https://docs.example/brief?id=" + encodeURIComponent(seed) + "#review";
  const table = "cells\t\t  a\r\nα\tβ\t";
  const body = createHash("sha256").update(seed).digest();
  const host = worker(profile);
  try {
    await host.attach(page);
    const image = await capture(page, seed, url, table, Array.from(body));
    await page.locator("#close").click();
    await page.locator("#restore").click();
    await expect(page.locator("#review")).toBeVisible();
    await page.locator("#save-copy").click();
    await expect(page.locator("#review")).toBeHidden();
    await verify(page, url, table, body, image);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
