/** @file Exercise capture from an active selection, filing and failure recovery without leaving this window. */
// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import type { Editor } from "../native-ui/editor";
import { capture, mountInbox, openInbox } from "../native-ui/inbox";

const beside = vi.hoisted(() => vi.fn());
vi.mock("../native-ui/tabs", () => ({ openBeside: beside }));
vi.mock("../native-ui/mention", () => ({
  bindMentions: vi.fn(),
  renderMentions: (_editor: unknown, host: HTMLElement, body: string) => {
    host.textContent = body;
  },
  mentionText: (_data: object, text: string) => text,
}));
const invoke = vi.fn();
const paint = vi.fn();
let editor: Editor;
let data: Workspace;
let serial: string;
let item: string;

/** Find one element from the current host.
 * @param id - Stable control ID.
 * @returns The mounted control.
 */
function field(id: string): HTMLTextAreaElement {
  return document.getElementById(id) as HTMLTextAreaElement;
}
/** Let the serialized native command and focus continuation finish. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
/** Capture a private idea in a valid current repository.
 * @returns Fresh native snapshot.
 */
function snapshot(): Workspace {
  return {
    repositoryId: serial,
    revision: 7,
    schemaVersion: 5,
    writable: true,
    fileName: "Private.daymark",
    tabsEnabled: true,
    topicIds: ["coast", "archive"],
    points: [],
    replies: [],
    links: [],
    occurrences: [],
    topics: [
      { id: "coast", title: "Coast" },
      { id: "archive", title: "Hidden", archived: true },
    ],
    tasks: [{ id: "task", title: "Read reports", topicId: "coast", status: "todo" }],
    meetings: [{ id: "meeting", title: "Review", topicId: "coast" }],
    workflows: {
      inbox: {
        items: [
          {
            id: item,
            body: "Take <script> notes",
            createdMs: 1,
            originKind: "meeting",
            originId: "meeting",
            filedId: null,
            filedKind: null,
          },
        ],
      },
    },
  };
}
beforeEach(() => {
  serial = crypto.randomUUID();
  item = crypto.randomUUID();
  data = snapshot();
  editor = {
    drafts: { data, dirty: true },
    paint,
    selected: "meeting",
    view: "meeting",
    destination: () => "coast",
  } as unknown as Editor;
  document.body.innerHTML =
    '<main><span id="file-name"></span><span id="status"></span><div id="inbox-slot"></div><textarea id="draft"></textarea></main>';
  field("file-name").dataset.id = serial;
  field("draft").value = "A thought worth keeping";
  field("draft").focus();
  field("draft").setSelectionRange(2, 9, "backward");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  mountInbox(editor);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  document.body.replaceChildren();
});
it("restores selection after Escape and sends no text", () => {
  capture(editor);
  expect(document.activeElement).toBe(field("capture-idea"));
  expect(field("capture-dialog").textContent).toContain(serial);
  expect(field("capture-dialog").textContent).toContain(data.fileName);
  field("capture-idea").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(field("draft"));
  expect(field("draft").selectionDirection).toBe("backward");
  expect(field("draft").selectionStart).toBe(2);
  expect(field("draft").selectionEnd).toBe(9);
  expect(invoke).not.toHaveBeenCalled();
});
it("does not deliver the idea to another repository if a window changes", async () => {
  field("capture-open").click();
  field("capture-idea").value = "Private";
  editor.drafts.data = { ...data, repositoryId: crypto.randomUUID() };
  field("capture-submit").click();
  await settle();
  expect(invoke).not.toHaveBeenCalled();
  expect(field("capture-idea").value).toBe("Private");
  expect(field("capture-dialog").textContent).toContain("changed repositories");
});
/** Press Enter in the current capture field.
 * @param options - Modifier or composition settings.
 */
function submit(options: KeyboardEventInit = {}): void {
  field("capture-idea").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true, ...options }),
  );
}
/** Inspect a native command after the asynchronous write.
 * @param index - Command sequence number, starting at zero.
 * @returns Decoded command.
 */
function sent(index = 0) {
  return invoke.mock.calls[index][1].request.command;
}
it("sends a single explicit Enter, binding the meeting without touching its draft", async () => {
  expect(field("capture-open").dispatchEvent(new MouseEvent("mousedown", { cancelable: true }))).toBe(
    false,
  );
  field("capture-open").click();
  openInbox(editor);
  expect(field("inbox-dialog")).toBeNull();
  const idea = field("capture-idea");
  for (const body of ["  ", "\0", "é".repeat(32769)]) {
    idea.value = body;
    submit();
    expect(field("capture-dialog").textContent).toContain("64 KiB");
  }
  idea.value = "   Follow up\n<script> @today";
  for (const event of [
    { repeat: true },
    { shiftKey: true },
    { isComposing: true },
    { altKey: true },
    { key: "Backspace" },
  ])
    submit(event);
  await settle();
  expect(invoke).not.toHaveBeenCalled();
  const next = { ...data, revision: 8 };
  invoke.mockResolvedValueOnce(next);
  paint.mockImplementationOnce(() => field("draft").replaceWith(field("draft").cloneNode(true)));
  submit();
  submit();
  capture(editor);
  const cancel = new Event("cancel", { cancelable: true });
  field("capture-dialog").dispatchEvent(cancel);
  expect(cancel.defaultPrevented).toBe(true);
  idea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(field("capture-dialog")).toBeTruthy();
  await settle();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(sent()).toEqual({
    kind: "workflow",
    version: 1,
    expectedRevision: 7,
    mutationId: expect.any(String),
    feature: "inbox",
    edit: {
      kind: "capture",
      repositoryId: serial,
      body: idea.value,
      originKind: "meeting",
      originId: "meeting",
    },
  });
  expect(field("capture-dialog")).toBeNull();
  expect(editor.drafts.data).toBe(next);
  expect(editor.drafts.dirty).toBe(true);
  expect(field("draft").selectionStart).toBe(2);
  expect(field("draft").selectionEnd).toBe(9);
  expect(document.activeElement).toBe(field("draft"));
  expect(field("status").textContent).toContain("Added to Inbox");
});
it("replays the exact request after an interrupted response and reads the latest revision", async () => {
  editor.view = "action";
  editor.selected = "task";
  capture(editor);
  expect(field("capture-dialog").textContent).toContain("Read reports");
  invoke
    .mockRejectedValueOnce("host_unavailable")
    .mockResolvedValueOnce({ ...data, revision: 8 })
    .mockResolvedValueOnce({ ...data, revision: 9 });
  field("capture-idea").value = "A next step";
  submit();
  await settle();
  expect(field("capture-idea").value).toBe("A next step");
  field("capture-idea").value = "Other idea";
  submit();
  await settle();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(field("capture-dialog").textContent).toContain("unconfirmed");
  field("capture-idea").value = "A next step";
  submit();
  await settle();
  expect(sent().edit).toMatchObject({ originKind: "task", originId: "task" });
  expect(sent(1)).toEqual(sent());
  expect(sent(2)).toEqual({ kind: "read", version: 1 });
  expect(editor.drafts.data.revision).toBe(9);
});
it("requires a fresh confirmation and keeps the text after a stale snapshot", async () => {
  editor.view = "week";
  invoke
    .mockRejectedValueOnce("stale_revision")
    .mockResolvedValueOnce({ ...data, revision: 8 })
    .mockResolvedValueOnce({ ...data, revision: 9 });
  capture(editor);
  field("capture-idea").value = "No record";
  submit();
  await settle();
  expect(field("capture-idea").value).toBe("No record");
  expect(field("capture-dialog").textContent).toContain("changed. Review");
  expect(document.activeElement).toBe(field("capture-idea"));
  submit();
  await settle();
  expect(sent(2)).toMatchObject({ expectedRevision: 8, edit: { kind: "capture", body: "No record" } });
  expect(sent(2).edit).not.toHaveProperty("originId");
  expect(sent(2).mutationId).not.toBe(sent().mutationId);
});
it("ignores missing and read-only destinations, including a lock after opening", async () => {
  mountInbox(editor);
  capture(editor);
  field("capture-idea").value = "Retain";
  data.writable = false;
  submit();
  await settle();
  expect(invoke).not.toHaveBeenCalled();
  expect(field("capture-idea").value).toBe("Retain");
  expect(field("capture-dialog").textContent).toContain("writable");
  document.querySelector("dialog")!.close();
  mountInbox(editor);
  capture(editor);
  expect(field("capture-dialog")).toBeNull();
  expect(field("capture-open")).toBeNull();
  openInbox(editor);
  expect(field("inbox-body-" + item).textContent).toContain("Take");
  expect(field("inbox-task-" + item)).toBeNull();
  document.querySelector("dialog")!.close();
  data.workflows = undefined;
  mountInbox(editor);
  openInbox(editor);
  expect(field("inbox-dialog")).toBeNull();
});
it("refuses a response for a different file or repository", async () => {
  invoke
    .mockRejectedValueOnce("different_repository")
    .mockResolvedValueOnce({ ...data, fileName: "Other.daymark" });
  capture(editor);
  field("capture-idea").value = "Bound";
  for (let i = 0; i < 2; i++) {
    submit();
    await settle();
    expect(field("capture-dialog").textContent).toContain("changed repositories");
    expect(editor.drafts.data).toBe(data);
  }
  document.querySelector("dialog")!.close();
});
/** Build the freshly committed follow-up with its checked undo group.
 * @returns A host projection with the item safely filed.
 */
function filed(): Workspace {
  const result = snapshot();
  const idea = result.workflows!.inbox!.items[0];
  idea.filedKind = "task";
  idea.filedId = "task";
  result.revision = 8;
  result.workflows!.timeline = {
    days: 7,
    bin: [],
    completed: {},
    device: "local",
    events: [
      {
        revision: 8,
        time: 1,
        device: "local",
        action: "inbox.file",
        change: crypto.randomUUID(),
        target: "task",
        undone: false,
      },
    ],
  };
  return result;
}
it("files a linked follow-up, offers one checked undo and restores the original idea", async () => {
  invoke.mockResolvedValueOnce(filed()).mockResolvedValueOnce({ ...data, revision: 9 });
  expect(field("inbox-count").textContent).toBe("1");
  expect(field("inbox-open").dispatchEvent(new MouseEvent("mousedown", { cancelable: true }))).toBe(
    false,
  );
  field("inbox-open").click();
  expect(field("inbox-body-" + item).textContent).toBe("Take <script> notes");
  expect(document.querySelector("script")).toBeNull();
  expect(field("inbox-topic-" + item).children).toHaveLength(1);
  expect(document.activeElement).toBe(field("inbox-follow-" + item));
  field("inbox-follow-" + item).click();
  await settle();
  expect(sent().edit).toEqual({
    kind: "file",
    as: "follow",
    repositoryId: serial,
    id: item,
    topicId: "coast",
  });
  expect(document.activeElement).toBe(field("inbox-beside-" + item));
  expect(field("inbox-pending").textContent).toContain("0");
  field("inbox-undo-" + item).click();
  await settle();
  expect(sent(1)).toMatchObject({
    feature: "timeline",
    expectedRevision: 8,
    edit: { kind: "undo", revision: 8, repositoryId: serial },
  });
  expect(field("inbox-dialog").textContent).toContain("Returned to Inbox");
  expect(field("inbox-undo-" + item)).toBeNull();
  expect(document.activeElement).toBe(field("inbox-follow-" + item));
  expect(field("inbox-body-" + item).textContent).toBe("Take <script> notes");
});
it("navigates to the filed target beside the still-focused draft", async () => {
  editor.drafts.data = filed();
  mountInbox(editor);
  expect(field("inbox-count").textContent).toBe("0");
  openInbox(editor, item);
  expect(field("inbox-undo-" + item)).toBeNull();
  beside.mockReturnValueOnce(false).mockReturnValueOnce(true);
  field("inbox-beside-" + item).click();
  expect(field("inbox-dialog").textContent).toContain("unavailable");
  field("inbox-beside-" + item).click();
  expect(beside).toHaveBeenLastCalledWith(editor, "task", "task");
  expect(field("inbox-dialog")).toBeNull();
  expect(document.activeElement).toBe(field("draft"));
  expect(field("draft").selectionStart).toBe(2);
  expect(invoke).not.toHaveBeenCalled();
});
it.each(["task", "note", "resource"])(
  "keeps the original, then files as a %s in the selected topic",
  async (as) => {
    const idea = data.workflows!.inbox!.items[0];
    idea.originId = "missing";
    data.topics.push({ id: "work", title: "Work" });
    const next = filed();
    next.workflows!.timeline!.events[0].device = "another";
    invoke.mockRejectedValueOnce("out_of_scope").mockResolvedValueOnce(next);
    openInbox(editor);
    expect(field("inbox-follow-" + item).disabled).toBe(true);
    expect(document.activeElement).toBe(field("inbox-note-" + item));
    field("inbox-topic-" + item).value = "work";
    field("inbox-task-" + item).click();
    await settle();
    expect(field("inbox-body-" + item).textContent).toBe(idea.body);
    expect(field("inbox-topic-" + item).value).toBe("work");
    field("inbox-" + as + "-" + item).click();
    await settle();
    expect(sent(1).edit).toEqual({ kind: "file", as, id: item, topicId: "work", repositoryId: serial });
    expect(sent(1).mutationId).not.toBe(sent().mutationId);
    expect(field("inbox-undo-" + item)).toBeNull();
    expect(document.querySelector(".dialog-error")!.textContent).toBe("");
  },
);
it("avoids accidental filing on a missing backlink and requires an active destination", () => {
  data.topics[0].archived = true;
  openInbox(editor, "missing");
  expect(field("inbox-dialog").textContent).toContain("unavailable");
  expect(field("inbox-body-" + item)).toBeNull();
  field("inbox-pending").click();
  expect(field("inbox-dialog").textContent).toContain("Create an active topic");
  expect(field("inbox-follow-" + item)).toBeNull();
  expect(document.activeElement).toBe(field("inbox-entry-" + item));
  field("inbox-filed").click();
  expect(field("inbox-dialog").textContent).toContain("Ideas you capture");
});
it("pages ideas without losing the target and avoids opening deleted targets", () => {
  const items = data.workflows!.inbox!.items;
  for (let i = 1; i < 17; i++)
    items.push({ ...items[0], id: crypto.randomUUID(), originId: null, originKind: null });
  items.push({ ...items[0], id: "missing", filedId: "deleted", filedKind: "resource" });
  openInbox(editor);
  expect(document.querySelectorAll("article")).toHaveLength(16);
  field("inbox-more").click();
  expect(document.querySelectorAll("article")).toHaveLength(17);
  expect(document.activeElement).toBe(field("inbox-note-" + items[16].id));
  field("inbox-entry-" + items[0].id).click();
  expect(document.activeElement).toBe(field("inbox-follow-" + item));
  field("inbox-filed").click();
  expect(field("inbox-beside-missing").disabled).toBe(true);
  expect(document.activeElement).toBe(field("inbox-entry-missing"));
});
it("removes a closed panel before the next shortcut and ignores a delayed close event", () => {
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  capture(editor);
  const old = document.querySelector("dialog")!;
  field("capture-idea").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(old.isConnected).toBe(false);
  expect(document.activeElement).toBe(field("draft"));
  capture(editor);
  old.dispatchEvent(new Event("close"));
  expect(document.querySelectorAll("#capture-idea")).toHaveLength(1);
  expect(document.activeElement).toBe(field("capture-idea"));
  document.querySelector("dialog")!.dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(document.activeElement).toBe(field("draft"));
  expect(invoke).not.toHaveBeenCalled();
});
it("removes the source on stale refresh if a meeting is archived, then requires confirmation", async () => {
  const latest = snapshot();
  latest.revision = 8;
  latest.topics[0].archived = true;
  invoke
    .mockRejectedValueOnce("stale_revision")
    .mockResolvedValueOnce(latest)
    .mockResolvedValueOnce({ ...latest, revision: 9 });
  capture(editor);
  expect(field("capture-dialog").textContent).toContain("From Review");
  field("capture-idea").value = "Keep this idea";
  submit();
  await settle();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(field("capture-dialog").textContent).toContain("without a linked source");
  expect(field("capture-idea").value).toBe("Keep this idea");
  submit();
  await settle();
  expect(sent(2).edit).toEqual({ kind: "capture", body: "Keep this idea", repositoryId: serial });
});
it("refuses a missing destination and avoids moving focus into a different window", async () => {
  capture(editor);
  field("file-name").remove();
  field("capture-idea").value = "Keep";
  submit();
  await settle();
  expect(invoke).not.toHaveBeenCalled();
  const old = document.querySelector("dialog")!;
  const replacement = document.createElement("dialog");
  document.body.append(replacement);
  replacement.showModal();
  replacement.tabIndex = -1;
  replacement.focus();
  old.close();
  expect(document.activeElement).toBe(replacement);
});
