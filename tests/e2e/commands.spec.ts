/** @file Replay the preview workflow against the in-memory v1 contract without a native transport. */
import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bindCommands } from "../../src/controllers/commands";
import type { Request } from "../../src/entities/action";
import type { Command, Snapshot } from "../../src/entities/commands";
import { emptySnapshot, ReferenceRepository } from "../../src/prototype/command-repository";
import { fixtureFactory, newSeed } from "../support/fixtures";

/**
 * Translate only the original one-card scenario. The old form has no agenda point field,
 * so the test supplies a generated point for the reply.
 * @param input - Command emitted by the existing preview.
 * @param current - Last snapshot seen by this window.
 * @param point - Generated text of the meeting question.
 * @returns Equivalent v1 command for this scenario.
 */
function translate(input: Request, current: Snapshot, point: string): Command {
  if (input.kind === "list") return { version: 1, kind: "read" };
  const mutation = {
    version: 1 as const,
    expectedRevision: current.revision,
    mutationId: crypto.randomUUID(),
  };
  if (input.kind === "move") {
    const [row] = current.occurrences;
    return {
      ...mutation,
      kind: "move",
      taskId: input.id,
      occurrenceId: row.id,
      from: row.planned[0],
      to: input.planned,
    };
  }
  const { meeting, reply, planned, due, task } = input.draft;
  return {
    ...mutation,
    kind: "capture",
    topicId: current.topicIds[0],
    meeting,
    point: { text: point, reply },
    action: { title: task, planned: [planned], due },
  };
}

test("replay the Friday to Monday workflow through the v1 reference handler", async ({ page }) => {
  const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
  console.log("DAYMARK_SEED=" + seed);
  const next = fixtureFactory(seed);
  const draft = { ...next(), planned: "2032-01-02", due: "2032-01-07" };
  const point = next().task;
  let view = emptySnapshot(crypto.randomUUID(), [crypto.randomUUID()]);
  const repo = new ReferenceRepository(view);
  const send = bindCommands(repo);
  await page.exposeFunction("daymark", (input: Request) => {
    const result = send(translate(input, view, point));
    if (!result.ok) throw Error(result.error.code);
    view = result.snapshot;
    return view.tasks.map((task) => ({
      id: task.id,
      task: task.title,
      meetingId: view.meetings[0].id,
      meeting: view.meetings[0].title,
      reply: view.replies[0].text,
      planned: view.occurrences[0].planned[0],
      due: view.occurrences[0].due,
    }));
  });
  await page.goto(pathToFileURL(resolve("tests/e2e/workspace.html")).href);
  await expect(page.getByRole("button")).toBeEnabled();
  for (const [name, value] of Object.entries(draft)) {
    await page.locator('[name="' + name + '"]').fill(value);
  }
  await page.getByRole("button", { name: "Save action" }).press("Enter");
  await expect(page.getByText(draft.task)).toBeVisible();
  const before = view;
  expect(before.revision).toBe(1);
  expect(before.links).toEqual([
    {
      kind: "action",
      taskId: before.tasks[0].id,
      meetingId: before.meetings[0].id,
      pointId: before.points[0].id,
      replyId: before.replies[0].id,
    },
  ]);
  const [occurrence] = before.occurrences;
  expect(occurrence).toMatchObject({
    taskId: before.tasks[0].id,
    planned: [draft.planned],
    due: draft.due,
  });
  await page.getByLabel("Move to").fill("2032-01-05");
  await page.keyboard.press("Tab");
  const expected = { ...before, revision: 2, occurrences: [{ ...occurrence, planned: ["2032-01-05"] }] };
  const peer = bindCommands(repo);
  await expect
    .poll(() => peer({ version: 1, kind: "read" }))
    .toEqual({ version: 1, ok: true, snapshot: expected });
  await page.reload();
  await expect(page.getByLabel("Move to")).toHaveValue("2032-01-05");
  await expect(page.getByText("Due 07.01.2032")).toBeVisible();
  await page.getByText(draft.meeting).click();
  await expect(page.locator("article p")).toHaveText(draft.reply);
});
