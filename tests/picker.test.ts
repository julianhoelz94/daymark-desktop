/** @file Check native focus and localized errors without opening files. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { mountPicker } from "../native-ui/picker";

beforeEach(() => {
  const page = new DOMParser().parseFromString(
    readFileSync("native-ui/index.html", "utf8"),
    "text/html",
  );
  document.body.replaceChildren(...page.body.children);
});

it("starts in local mode with keyboard access to all three native operations", async () => {
  await import("../native-ui/index");
  expect(document.title).toBe("Daymark");
  expect(document.documentElement.lang).toBe("en");
  expect(document.getElementById("mode")!.textContent).toBe("Local only");
  expect(document.activeElement!.id).toBe("create");
  const buttons = Array.from(document.querySelectorAll("button"));
  expect(buttons.map((button) => button.id)).toEqual(["create", "open", "restore"]);
  const status = document.querySelector('[role="status"]')!;
  expect(status.textContent).toBe("Keep your meetings and tasks in one local file.");
  for (const [index, button] of buttons.entries()) {
    expect(button.disabled).toBe(false);
    expect(button.tabIndex).toBe(0);
    const name = document.getElementById(button.getAttribute("aria-labelledby")!)!;
    expect(name.textContent).toBe(["Create repository", "Open repository", "Restore backup"][index]);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBeTruthy();
    button.click();
    await vi.waitFor(() =>
      expect(status.textContent).toBe("Open Daymark Desktop to work with local files."),
    );
  }
});

it("renders long translations as text and falls back per missing key", () => {
  mountPicker("en-XA", { "create-label": "<b>A longer action name than the original label</b>" });
  const label = document.getElementById("create-label")!;
  expect(document.documentElement.lang).toBe("en-XA");
  expect(label.textContent).toBe("<b>A longer action name than the original label</b>");
  expect(label.children).toHaveLength(0);
  expect(label.lang).toBe("en-XA");
  expect(document.getElementById("restore-label")!.lang).toBe("en");
  expect(document.getElementById("restore-label")!.textContent).toBe("Restore backup");
});

it("uses English for an unknown locale", () => {
  mountPicker("zz");
  expect(document.documentElement.lang).toBe("en");
  expect(document.getElementById("heading")!.textContent).toBe("Choose a repository");
});
