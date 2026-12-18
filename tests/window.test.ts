/** @file Check DOM rendering, recovery and literal text in a simulated browser. */
// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fixtureFactory } from "./support/fixtures";
import type { Request, Action } from "../src/entities/action";

it("keeps unsaved input, renders literal markup and rolls back a failed move", async () => {
  const html = readFileSync("tests/e2e/workspace.html", "utf8");
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const draft = { ...fixtureFactory()(), task: "<b>test</b>" };
  let rows: Action[] = [];
  let fail = true;
  window.daymark = async (request: Request) => {
    if (request.kind === "list") return rows;
    if (fail) throw Error();
    if (request.kind === "capture") rows = [{ ...request.draft, id: "1", meetingId: "2" }];
    return rows;
  };
  await import("../src/ui/index");
  const form = document.querySelector("form")!;
  const result = document.querySelector("output")!;
  for (const [name, value] of Object.entries(draft))
    (form.elements.namedItem(name) as HTMLInputElement).value = value;
  form.requestSubmit();
  await vi.waitFor(() => expect(result.textContent).toContain("Could not"));
  expect((form.elements.namedItem("task") as HTMLInputElement).value).toBe(draft.task);
  fail = false;
  form.requestSubmit();
  await vi.waitFor(() => expect(result.textContent).toEqual("1 saved"));
  expect(document.querySelector("h3")!.textContent).toBe(draft.task);
  expect(document.querySelector("b")).toBeNull();
  fail = true;
  const date = document.querySelector("article input") as HTMLInputElement;
  date.value = "2033-01-02";
  date.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(result.textContent).toContain("Could not"));
  expect((document.querySelector("article input") as HTMLInputElement).value).toBe(draft.planned);
});
