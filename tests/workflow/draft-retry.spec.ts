/** @file Interrupt a committed task before the acknowledgement reaches its durable draft. */
import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worker } from "./worker";

/** Only the test pipe's task response is held. SQLite and the checkpoint store run unchanged. */
interface Pipe {
  requestFromWindow: (request: { command?: { kind: string } }) => Promise<{
    data?: { tasks: { id: string }[] };
  }>;
}

test("resubmitting the recovered task after a lost reply opens the original record", async ({
  page,
}) => {
  const profile = mkdtempSync(join(tmpdir(), "daymark-draft-retry-"));
  const title = "Collect the press proof";
  let host = worker(profile);
  try {
    await host.attach(page);
    await page.locator("#create").click();
    await page.locator("#topic").fill("Printing");
    await page.locator("#topic").press("Enter");
    await page.locator("#new-task").click();
    await page.locator("#task").fill(title);
    await expect(page.locator("#draft-state")).toContainText("Draft saved");
    await page.evaluate(() => {
      const pipe = window as unknown as Pipe;
      const forward = pipe.requestFromWindow;
      pipe.requestFromWindow = async (request) => {
        const reply = await forward(request);
        if (request.command?.kind !== "task" || !reply.data) return reply;
        document.body.dataset.committed = reply.data.tasks[0].id;
        return new Promise<never>(() => {});
      };
    });
    await page.locator("#save-action").click();
    await expect(page.locator("body")).toHaveAttribute("data-committed", /.+/);
    const id = await page.locator("body").getAttribute("data-committed");
    await host.stop(true);
    await page.close();

    host = worker(profile);
    const next = await page.context().newPage();
    await host.attach(next);
    await next.locator("#open").click();
    await next.getByRole("button", { name: /Recovered draft/ }).click();
    await expect(next.locator("#task")).toHaveValue(title);
    await next.locator("#save-action").click();
    await expect(next.locator("#action-name")).toHaveAttribute("data-id", id!);
    await expect(next.locator("#revision")).toHaveText("Revision 2");
    await expect(next.locator("#actions button")).toHaveCount(1);
  } finally {
    await host.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
