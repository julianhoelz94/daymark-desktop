/** @file Measure browser search indexing and keystroke-to-visible-result latency independently. */
import { expect, test, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Workspace } from "../../native-ui/bridge";

/** Metrics exist only in this test's offline browser context. */
type Timed = Window & { indexMs?: number; sample?: Promise<{ id?: string; ms: number }> };

/**
 * Generate repeated titles across topics, a reply-only keyword and 10,000 reproducible tasks.
 * @param seed - Printable replay key, independent of user data.
 * @returns Synthetic desktop snapshot.
 */
function generate(seed: string): Workspace {
  let state = createHash("sha256").update(seed).digest().readUInt32LE();
  const topics = Array.from({ length: 100 }, (_, i) => ({ id: "topic-" + i, title: "Group " + i }));
  const tasks = Array.from({ length: 10_000 }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return {
      id: "item-" + state.toString(16).padStart(8, "0"),
      topicId: topics[state % topics.length].id,
      title: i < 2 ? "Studio" : "Task " + i + " " + state.toString(36),
      status: "todo" as const,
    };
  });
  return {
    repositoryId: "timing",
    fileName: "Timing.daymark",
    writable: true,
    schemaVersion: 3,
    revision: 1,
    topics,
    topicIds: topics.map((row) => row.id),
    tasks,
    occurrences: tasks.map((task) => ({ id: "o-" + task.id, taskId: task.id, planned: [], due: null })),
    meetings: [{ id: "morning", topicId: topics[0].id, title: "Review" }],
    points: [{ id: "design", meetingId: "morning", text: "Design" }],
    replies: [{ id: "colour", pointId: "design", text: "Lavender" }],
    links: [],
  };
}

/**
 * Measure only the index construction, after loading and rendering the host snapshot.
 * @param page - Offline profile with no filesystem-backed repository.
 * @param fixture - Generated rows delivered once through the current-window request.
 */
async function open(page: Page, fixture: Workspace): Promise<void> {
  await page.addInitScript((data) => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async (_: string, { request }: { request: { kind: string } }) => {
          if (request.kind !== "current") throw Error("Unexpected host call");
          return data;
        },
      },
    });
    let start = 0;
    const observer = new MutationObserver(() => {
      const index = document.getElementById("search-panel")?.dataset.index;
      if (index === "building") start = performance.now();
      if (index === "ready") {
        (window as Timed).indexMs = performance.now() - start;
        observer.disconnect();
      }
    });
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["data-index"] });
  }, fixture);
  await page.goto(pathToFileURL(resolve("dist/native/index.html")).href);
  await expect(page.locator("#search-panel")).toHaveAttribute("data-index", "ready");
}

/**
 * Measure a real final key, wait for the results to change, then allow one complete paint interval.
 * @param page - Workspace with its index ready.
 * @param phrase - Search text ending in a simple keyboard key.
 * @param expected - First expected record ID.
 * @returns Elapsed milliseconds at the first visible result.
 */
async function measure(page: Page, phrase: string, expected: string): Promise<number> {
  const box = page.locator("#search-query");
  await box.fill(phrase.slice(0, -1));
  await box.evaluate((input) => {
    input.addEventListener(
      "keydown",
      () => {
        const start = performance.now();
        const list = document.getElementById("search-results")!;
        (window as Timed).sample = new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            observer.disconnect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const first = list.querySelector("button");
                resolve({
                  id: first?.getBoundingClientRect().height ? first.dataset.id : undefined,
                  ms: performance.now() - start,
                });
              }),
            );
          });
          observer.observe(list, { childList: true });
        });
      },
      { once: true, capture: true },
    );
  });
  await box.press(phrase.at(-1)!);
  const reading = await page.evaluate(() => (window as Timed).sample!);
  expect(reading.id).toBe(expected);
  return reading.ms;
}

test("measure indexing and visible search latency for 10,000 synthetic tasks", async ({ page }) => {
  const seed = process.env.DAYMARK_WORKFLOW_SEED ?? randomUUID().slice(0, 8);
  console.log("Search timing seed", seed);
  const fixture = generate(seed);
  await open(page, fixture);
  const indexMs = await page.evaluate(() => (window as Timed).indexMs!);
  expect(indexMs).toBeGreaterThan(0);
  const samples: number[] = [];
  const firstTask = fixture.tasks
    .slice(2)
    .map((row) => row.id)
    .sort()[0];
  for (let i = 0; i < 40; i++) {
    const target = fixture.tasks[2 + ((i * 919) % 9998)];
    samples.push(
      i % 4 === 0 ? await measure(page, "t", firstTask) : await measure(page, target.title, target.id),
    );
  }
  samples.sort((a, b) => a - b);
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
  const targetMs = 150;
  console.log("Search timing", {
    indexMs,
    p95,
    samples: samples.length,
    targetMs,
    metTarget: p95 < targetMs,
  });
  await page.locator("#search-query").fill("Studio");
  const repeated = page.locator("#search-results button");
  await expect(repeated).toHaveCount(2);
  const ids = await repeated.evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("data-id")),
  );
  expect(ids).toEqual(
    fixture.tasks
      .slice(0, 2)
      .map((row) => row.id)
      .sort(),
  );
  await page.locator("#search-query").fill("Lavender");
  await expect(page.locator("#search-results button")).toHaveAttribute("data-id", "colour");
  // Shared runners can delay paint even with an idle renderer. Use an isolated run for the time limit.
  if (process.env.DAYMARK_CHECK_SEARCH_TARGET === "1") expect(p95).toBeLessThan(targetMs);
});
