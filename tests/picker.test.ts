/** @file Check the native picker's labels, keyboard focus and unavailable actions without file access. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { mountPicker } from "../native-ui/picker";

beforeEach(() => {
  const page = new DOMParser().parseFromString(
    readFileSync("native-ui/index.html", "utf8"),
    "text/html",
  );
  document.body.replaceChildren(...page.body.children);
});

it("starts in local mode, explains unavailable actions and keeps them keyboard discoverable", async () => {
  await import("../native-ui/index");
  expect(document.title).toBe("Daymark");
  expect(document.documentElement.lang).toBe("en");
  expect(document.getElementById("mode")!.textContent).toBe("Local only");
  expect(document.activeElement!.id).toBe("create");
  const buttons = Array.from(document.querySelectorAll("button"));
  expect(buttons.map((button) => button.id)).toEqual(["create", "open", "restore"]);
  const status = document.querySelector('[role="status"]')!;
  expect(status.textContent).toBe("File actions are unavailable in this preview.");
  for (const [index, button] of buttons.entries()) {
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.tabIndex).toBe(0);
    const name = document.getElementById(button.getAttribute("aria-labelledby")!)!;
    expect(name.textContent).toBe(["Create repository", "Open repository", "Restore backup"][index]);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBeTruthy();
    button.click();
    expect(status.textContent).toBe(
      ["Creating repositories", "Opening repositories", "Restoring backups"][index] +
        " is unavailable in this preview.",
    );
  }
});

it("renders translations as text and falls back per missing label or error", () => {
  mountPicker("en-XA", {
    "create-label": "<b>A longer action name</b>",
    "create-error": "Creating a new file is unavailable.",
  });
  const label = document.getElementById("create-label")!;
  expect(document.documentElement.lang).toBe("en-XA");
  expect(label.textContent).toBe("<b>A longer action name</b>");
  expect(label.children).toHaveLength(0);
  expect(label.lang).toBe("en-XA");
  expect(document.getElementById("restore-label")!.lang).toBe("en");
  expect(document.getElementById("restore-label")!.textContent).toBe("Restore backup");
  const status = document.getElementById("status")!;
  document.getElementById("create")!.click();
  expect(status.textContent).toBe("Creating a new file is unavailable.");
  expect(status.lang).toBe("en-XA");
  document.getElementById("restore")!.click();
  expect(status.textContent).toBe("Restoring backups is unavailable in this preview.");
  expect(status.lang).toBe("en");
});

it("uses English for an unknown locale", () => {
  mountPicker("zz");
  expect(document.documentElement.lang).toBe("en");
  expect(document.getElementById("heading")!.textContent).toBe("Choose a repository");
});
