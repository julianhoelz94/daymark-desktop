/** @file Exercise the resource dialog, independent targets, paste isolation and command failures. */
// @vitest-environment jsdom
import { File as NativeFile } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Editor } from "../native-ui/editor";
import { mount, openResources, type ResourceItem } from "../native-ui/resources";
import { text } from "../native-ui/labels";

const commit = vi.fn();
const readText = vi.fn();
const writeText = vi.fn();
const invoke = vi.fn();
const paint = vi.fn();
const refresh = vi.fn();
const openRecord = vi.fn();
const base: ResourceItem = {
  id: "one",
  topicId: "a",
  title: "A bookmark",
  kind: "bookmark",
  mime: "text/uri-list",
  size: 67,
  filename: null,
  hash: "digest",
};
const bookmark = "https://docs.example/page?view=1";
const attachment: ResourceItem = {
  ...base,
  id: "two",
  topicId: "b",
  title: "Another",
  filename: "画像.bin",
  mime: "application/octet-stream",
  kind: "file",
};

/** Prepare a detached test view with controlled local clipboard and host. */
beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML =
    '<main><div id="feature-tools"></div><div id="meeting-view"><div class="agenda-eyebrow"></div></div><div id="note"><h3></h3></div><h2 id="action-name"></h2><textarea id="reply"></textarea><p id="status"></p></main>';
  vi.stubGlobal("navigator", { clipboard: { readText, writeText } });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  vi.stubGlobal("File", NativeFile);
  invoke.mockResolvedValue({ payload: btoa(bookmark) });
  readText.mockResolvedValue("  snippet\n");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Create a snapshot with independent note and task references.
 * @param topic - Active topic.
 * @param writable - Whether the host allows edits.
 * @param items - Generated metadata.
 * @returns One editor with inert host spies.
 */
function editor(topic = "a", writable = true, items = [base, attachment]): Editor {
  return {
    view: "meeting",
    selected: "m",
    topic,
    paint,
    openRecord,
    drafts: {
      commit,
      refresh,
      data: {
        writable,
        topics: [
          { id: "a", title: "Alpha" },
          { id: "b", title: "Bravo" },
          { id: "c", title: "Closed", archived: true },
        ],
        meetings: [{ id: "m", title: "Weekly" }],
        tasks: [{ id: "t", title: "Task" }],
        workflows: {
          resources: {
            items,
            links: [
              { resourceId: "one", kind: "note", id: "m" },
              { resourceId: "one", kind: "task", id: "t" },
            ],
          },
        },
      },
    },
  } as unknown as Editor;
}

/**
 * Find the latest dialog control after a synchronous repaint.
 * @param selector - Current workspace CSS selector.
 * @returns Connected control.
 */
function field<T extends HTMLElement = HTMLElement>(selector: string): T {
  return Array.from(document.querySelectorAll<T>(selector)).at(-1)!;
}
/**
 * Activate a localized button.
 * @param name - Visible button text.
 */
function click(name: string): void {
  Array.from(field("dialog").querySelectorAll("button"))
    .find((el) => el.textContent === name)!
    .click();
}
/** Wait for the serialized call and any async clipboard read to finish. */
async function idle(): Promise<void> {
  await vi.waitFor(() => expect(field("main").dataset.saving).toBeUndefined());
}
/**
 * Paste synthetic content at a specific editor.
 * @param target - Active typing or attachment surface.
 * @returns True when the dialog handled the gesture.
 */
function paste(target: HTMLElement): boolean {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: [], getData: (type: string) => (type === "text/plain" ? "x\ty" : "") },
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

it("leaves active writing and old snapshots untouched, requires an explicit All topics destination", async () => {
  const old = editor();
  old.drafts.data.workflows = undefined;
  mount(old);
  expect(field("#resources-open")).toBeUndefined();
  const app = editor("*");
  mount(app);
  expect(paste(field("#reply"))).toBe(false);
  field("#resources-open").click();
  expect(readText).not.toHaveBeenCalled();
  expect(paste(field("dialog input[type=search]"))).toBe(false);
  click(text("resFilePicker"));
  await idle();
  expect(field(".dialog-error").textContent).toBe(text("resChoose"));
  field("#resources-paste").click();
  await idle();
  expect(readText).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  const picker = field<HTMLSelectElement>("#resources-destination");
  expect(Array.from(picker.options, (o) => o.value)).toEqual(["", "a", "b"]);
  picker.value = "b";
  field("#resources-paste").click();
  await idle();
  expect(commit).toHaveBeenCalledWith({
    kind: "workflow",
    feature: "resources",
    edit: { kind: "add", topicId: "b", items: [expect.objectContaining({ kind: "snippet" })] },
  });
  expect(field<HTMLSelectElement>("#resources-destination").value).toBe("b");
  expect(field(".resources-message").textContent).toContain("Bravo");
});

it("attaches new pasted items and detaches only the current note, including names with markup", async () => {
  const app = editor();
  mount(app);
  field("#resources-note").click();
  expect(paste(field("#resources-paste"))).toBe(true);
  await idle();
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({
      edit: expect.objectContaining({
        kind: "add",
        target: { kind: "note", id: "m" },
        items: [expect.objectContaining({ kind: "table" })],
      }),
    }),
  );
  click(text("resUnlink"));
  await idle();
  expect(commit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      edit: { kind: "unlink", target: { kind: "note", id: "m" }, resourceId: "one" },
    }),
  );
  click(text("resLink"));
  await idle();
  expect(commit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      edit: { kind: "link", target: { kind: "note", id: "m" }, resourceId: "two" },
    }),
  );
  click("Task");
  expect(openRecord).toHaveBeenCalledWith("action", "t", undefined);
  openResources(app);
  click("Notes in Weekly");
  expect(openRecord).toHaveBeenLastCalledWith("meeting", "m", "note-body");
});

it("offers previews and externally opens only a visible verified destination", async () => {
  const app = editor();
  openResources(app);
  expect(invoke).not.toHaveBeenCalled();
  click("Preview");
  await idle();
  expect(field("pre").textContent).toBe(bookmark);
  expect(invoke).toHaveBeenCalledTimes(1);
  click(text("resOpen"));
  await idle();
  expect(invoke.mock.calls[1][1].request).toEqual({
    kind: "openBookmark",
    command: { resourceId: "one", hash: "digest" },
  });
  click("Preview");
  await idle();
  expect(field("pre")).toBeUndefined();
  click("Copy");
  await idle();
  expect(writeText).toHaveBeenCalledWith(bookmark);
  invoke.mockResolvedValueOnce({ payload: btoa("<img src=bad>") });
  click("Preview");
  await idle();
  expect(field("pre").textContent).toBe("<img src=bad>");
  expect(field("pre img")).toBeUndefined();
});

it("supports title and full-text search, type filtering and paged results", async () => {
  const app = editor("*");
  openResources(app);
  const input = field<HTMLInputElement>("input[type=search]");
  input.value = "画像";
  input.dispatchEvent(new Event("input"));
  expect(field("article strong").textContent).toBe("Another");
  input.value = "docs";
  input.dispatchEvent(new Event("input"));
  expect(field(".resources-list").textContent).toBe(text("resEmpty"));
  click(text("resDeep"));
  await idle();
  expect(field("article strong").textContent).toBe("A bookmark");
  const type = field<HTMLSelectElement>(".resources-filter select");
  type.value = "file";
  type.dispatchEvent(new Event("change"));
  expect(field("article")).toBeUndefined();
  openResources(editor("a", true, Array(101).fill(base)));
  expect(field("dialog").querySelectorAll("article")).toHaveLength(50);
  click(text("resMore"));
  expect(field("dialog").querySelectorAll("article")).toHaveLength(100);
  click(text("resDeep"));
  await idle();
  expect(field(".dialog-error").textContent).toBe(text("resNarrow"));
});

it("keeps a failed write visible and refreshes instead of retrying against a stale revision", async () => {
  const app = editor();
  openResources(app);
  click("Rename");
  field("article input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  click("Rename");
  const title = field<HTMLInputElement>("article input");
  title.value = " ";
  title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await idle();
  expect(field(".dialog-error").textContent).toBe(text("resInvalidName"));
  title.value = "Updated";
  title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await idle();
  expect(commit).toHaveBeenLastCalledWith(
    expect.objectContaining({ edit: { kind: "rename", title: "Updated", resourceId: "one" } }),
  );
  commit.mockRejectedValueOnce(Error("storage_error"));
  click("Paste");
  await idle();
  expect(field(".dialog-error").textContent).toBe(text("storage_error"));
  commit.mockRejectedValueOnce(Error("stale_revision"));
  click("Paste");
  await idle();
  expect(refresh).toHaveBeenCalledOnce();
  expect(field("#status").textContent).toBe(text("outdatedView"));
});

it("cancels a picker without writing and saves an exact file only on request", async () => {
  const app = editor("b");
  app.view = "action";
  app.selected = "t";
  mount(app);
  field("#resources-task").click();
  click(text("resFilePicker"));
  const files = field<HTMLInputElement>("#resources-files");
  files.dispatchEvent(new Event("change"));
  expect(commit).not.toHaveBeenCalled();
  Object.defineProperty(files, "files", { value: [new File(["body"], "résumé.txt")] });
  files.dispatchEvent(new Event("change"));
  await idle();
  expect(commit).toHaveBeenCalledTimes(1);
  invoke.mockResolvedValueOnce(false);
  click(text("resSave"));
  await idle();
  expect(field(".resources-message").textContent).toBe(text("resCancelled"));
  invoke.mockResolvedValueOnce(true);
  click(text("resSave"));
  await idle();
  expect(field(".resources-message").textContent).toBe(text("resSaved"));
});

it("waits for pending editing, hides unbound backup commands and keeps archived content read-only", () => {
  const app = editor("a", false);
  app.view = "week";
  mount(app);
  app.saveBeforeNavigation = (resume) => {
    app.saveBeforeNavigation = undefined;
    resume();
    return true;
  };
  field("#resources-open").click();
  expect(field(".resources-message").textContent).toBe(text("resRestore"));
  expect(field("#resources-paste")).toBeUndefined();
  expect(field(".resources-actions")).toBeUndefined();
  openResources(editor("c", true, [{ ...base, topicId: "c", kind: "snippet" }]));
  expect(field("dialog").querySelector(".resources-actions")?.textContent).not.toContain("Rename");
});
