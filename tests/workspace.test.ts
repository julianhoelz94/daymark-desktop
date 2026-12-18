/** @file Exercise the desktop DOM against synthetic IPC responses. No files are opened. */
// @vitest-environment jsdom
import { File as ClipboardFile } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Preview, Workspace } from "../native-ui/bridge";
import { mountPicker } from "../native-ui/picker";
import { element } from "../native-ui/elements";

const invoke = vi.fn();
const empty: Workspace = {
  fileName: "Cove.daymark",
  repositoryId: "cove",
  writable: true,
  schemaVersion: 2,
  revision: 0,
  topics: [],
  topicIds: [],
  meetings: [],
  points: [],
  replies: [],
  tasks: [],
  occurrences: [],
  links: [],
};
const topic: Workspace = {
  ...empty,
  revision: 1,
  topics: [{ id: "job", title: "Studio" }],
  topicIds: ["job"],
};
const first = { id: "one", topicId: "job", title: "Standup" };
const standup: Workspace = { ...topic, revision: 2, meetings: [first] };
const duplicate: Workspace = {
  ...standup,
  revision: 3,
  meetings: [first, { ...first, id: "two" }],
};
const question: Workspace = {
  ...duplicate,
  revision: 4,
  points: [{ id: "point", meetingId: "two", text: "A new point" }],
};
const notes: Workspace = {
  ...question,
  revision: 5,
  replies: [{ id: "reply", pointId: "point", text: "<em>line one</em>\nline two" }],
};
const linked: Workspace = {
  ...notes,
  revision: 6,
  tasks: [{ id: "task", topicId: "job", title: "Lights", status: "todo" }],
  occurrences: [{ id: "occ", taskId: "task", planned: ["2032-01-02"], due: "2032-01-07" }],
  links: [{ kind: "action", taskId: "task", meetingId: "two", pointId: "point", replyId: "reply" }],
};
const preview: Preview = {
  snapshot: linked,
  location: "Backups/Cove.daymark-backup",
  time: null,
  counts: { meeting: 2, task: 1 },
  target: "Studio/Cove.daymark",
  targetRevision: 7,
  differences: [{ table: "task", added: 1, removed: 0, changed: 0 }],
};

const page = new DOMParser().parseFromString(readFileSync("native-ui/index.html", "utf8"), "text/html");
beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  document.body.replaceChildren(
    ...Array.from(page.body.children, (child) => document.importNode(child, true)),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Wait for queued IPC responses to settle before inspecting the active view. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.querySelector("main")!.inert).toBeFalsy();
}

/**
 * Open an existing session or start unbound.
 * @param data - Result of the initial current-window read.
 */
async function launch(data: Workspace | null = null): Promise<void> {
  invoke.mockResolvedValueOnce(data);
  mountPicker();
  await settle();
}

/**
 * Activate a real control with an optional host response.
 * @param id - Stable control ID.
 * @param response - Synthetic result to queue, if any.
 */
async function click(id: string, response?: unknown): Promise<void> {
  if (response !== undefined) invoke.mockResolvedValueOnce(response);
  element(id).click();
  await settle();
}

/**
 * Submit the focused editor using its native key handler.
 * @param id - Stable field ID.
 * @param response - Snapshot after this individual write, if successful.
 */
async function enter(id: string, response?: Workspace): Promise<void> {
  if (response) invoke.mockResolvedValueOnce(response);
  const field = element(id);
  field.focus();
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await settle();
}

/** Choose the second identically titled meeting and explicitly link an action to its saved reply. */
async function openReplyAction(): Promise<void> {
  await launch(notes);
  element("meetings").querySelectorAll("button")[1].click();
  await click("link-reply-reply");
  expect(document.activeElement!.id).toBe("task");
}

/**
 * Simulate editing a control, including its draft event.
 * @param id - Field ID.
 * @param value - Synthetic text or ISO day.
 */
function edit(id: string, value: string): void {
  element<HTMLInputElement>(id).value = value;
  element(id).dispatchEvent(new Event("input", { bubbles: true }));
}

/** Read the last operation at the bridge boundary. @returns Captured IPC request. */
function last() {
  return invoke.mock.lastCall![1].request;
}

it("creates a topic and saves an empty meeting without a linked task", async () => {
  await launch();
  await click("create", empty);
  expect(document.activeElement!.id).toBe("topic");
  await click("add-topic");
  expect(element("status").classList.contains("error")).toBe(true);
  edit("topic", "Studio");
  await click("add-topic", topic);
  expect(last().command).toMatchObject({ kind: "topic", title: "Studio", expectedRevision: 0 });
  expect(last().command.mutationId).toMatch(
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  expect(document.activeElement!.id).toBe("meeting");
  edit("meeting", "Standup");
  await enter("meeting", standup);
  expect(last().command).toMatchObject({
    kind: "agenda",
    expectedRevision: 1,
    edit: { kind: "create", title: "Standup", topicId: "job" },
  });
  expect(last().command.edit.point).toBeUndefined();
  expect(element("saved-point")).toBeNull();
  expect(element("saved-reply")).toBeNull();
  expect(element("action-form").hidden).toBe(true);
});

it("navigates duplicate titles and preserves an exact, literal reply", async () => {
  await launch(standup);
  await click("new-meeting");
  edit("meeting", "Standup");
  await enter("meeting", duplicate);
  expect(element("meeting-name").dataset.id).toBe("two");
  expect(element("add-reply-point")).toBeNull();
  edit("add-point", "A new point");
  await enter("add-point", question);
  expect(last().command).toMatchObject({
    kind: "agenda",
    expectedRevision: 3,
    edit: { kind: "point", meetingId: "two", text: "A new point" },
  });
  expect(element("saved-point").dataset.id).toBe("point");
  expect(element("saved-reply")).toBeNull();
  edit("add-reply-point", notes.replies[0].text);
  await enter("add-reply-point", notes);
  expect(last().command).toMatchObject({
    kind: "agenda",
    expectedRevision: 4,
    edit: { kind: "reply", meetingId: "two", pointId: "point", text: notes.replies[0].text },
  });
  expect(element("saved-reply").textContent).toBe(notes.replies[0].text);
  expect(element("saved-reply").childElementCount).toBe(0);
  expect(element("action-form").hidden).toBe(true);
  await click("link-reply-reply");
  expect(document.activeElement!.id).toBe("task");
  edit("task", "Lights");
  edit("plan", "2032-01-02");
  edit("deadline", "2032-01-07");
  await click("save-action", linked);
  expect(last().command).toMatchObject({
    kind: "addAction",
    expectedRevision: 5,
    meetingId: "two",
    replyId: "reply",
    action: { planned: ["2032-01-02"], due: "2032-01-07" },
  });
  expect(element("planned-days").textContent).toBe("02.01.2032");
});

it("retains the deadline and both links across a move and meeting rename", async () => {
  await launch(linked);
  element("actions").querySelector("button")!.click();
  edit("move-to", "2032-01-05");
  const moved = {
    ...linked,
    revision: 7,
    occurrences: [{ ...linked.occurrences[0], planned: ["2032-01-05"] }],
  };
  await click("move", moved);
  expect(last().command).toMatchObject({
    kind: "move",
    taskId: "task",
    occurrenceId: "occ",
    from: "2032-01-02",
    to: "2032-01-05",
  });
  expect(element("planned-days").textContent).toBe("05.01.2032");
  expect(element("due-date").textContent).toBe("07.01.2032");
  await click("source-reply");
  expect(document.activeElement).toBe(element("saved-reply"));
  await click("meeting-name");
  edit("rename", "Revised");
  await enter("rename", {
    ...moved,
    revision: 8,
    meetings: [first, { ...notes.meetings[1], title: "Revised" }],
  });
  expect(last().command).toMatchObject({ kind: "rename", title: "Revised", meetingId: "two" });
  expect(element("meeting-name").textContent).toBe("Revised");
  element("linked-actions").querySelector("button")!.click();
  expect(element("action-name").dataset.id).toBe("task");
  element("meetings").querySelector("button")!.click();
  expect(element("saved-reply")).toBeNull();
  await click("close");
  expect(document.activeElement!.id).toBe("create");
});

it("serializes submissions and retries a lost reply using the same operation before reading current records", async () => {
  await openReplyAction();
  edit("task", "Lights");
  invoke.mockRejectedValueOnce("storage_error");
  element("save-action").click();
  element("save-action").click();
  await settle();
  expect(invoke).toHaveBeenCalledTimes(2);
  const original = last();
  expect(element<HTMLInputElement>("task").value).toBe("Lights");
  invoke.mockResolvedValueOnce(linked).mockResolvedValueOnce({ ...linked, revision: 9 });
  await click("save-action");
  expect(invoke.mock.calls[2][1].request).toEqual(original);
  expect(last().command.kind).toBe("read");
  expect(element("revision").textContent).toBe("Revision 9");
  expect(element("actions").childElementCount).toBe(1);
});

it("retains a stale draft when another window commits first and never submits it automatically", async () => {
  await launch(topic);
  edit("meeting", "Still editing");
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce(notes);
  await enter("meeting");
  expect(element("status").textContent).toContain("Another window");
  expect(element<HTMLInputElement>("meeting").value).toBe("Still editing");
  expect(last().command.kind).toBe("read");
  const original = invoke.mock.calls[1][1].request.command;
  await enter("meeting", {
    ...notes,
    revision: 6,
    meetings: [...notes.meetings, { ...first, id: "three", title: "Still editing" }],
  });
  expect(last().command.expectedRevision).toBe(notes.revision);
  expect(last().command.mutationId).not.toEqual(original.mutationId);
});

it("keeps a move draft usable when another window changes the source day", async () => {
  await launch(linked);
  element("actions").querySelector("button")!.click();
  edit("move-to", "06.01.2032");
  const updated = {
    ...linked,
    revision: 7,
    occurrences: [{ ...linked.occurrences[0], planned: ["2032-01-05"] }],
  };
  invoke.mockRejectedValueOnce("stale_revision").mockResolvedValueOnce(updated);
  await click("move");
  expect(element("status").textContent).toContain("Another window");
  expect(element("planned-days").textContent).toBe("05.01.2032");
  expect(element<HTMLInputElement>("move-to").value).toBe("06.01.2032");
  expect(element("next-monday").hidden).toBe(true);
  await click("move");
  expect(document.activeElement).toBe(element("move-from"));
  expect(invoke).toHaveBeenCalledTimes(3);
  await click("refresh", updated);
  expect(last().command.kind).toBe("read");
  edit("move-from", "2032-01-05");
  element("move-from").dispatchEvent(new Event("change"));
  expect(element("next-monday").textContent).toContain("12.01.2032");
  await click("move", {
    ...updated,
    revision: 8,
    occurrences: [{ ...updated.occurrences[0], planned: ["2032-01-06"] }],
  });
  expect(last().command).toMatchObject({
    expectedRevision: 7,
    from: "2032-01-05",
    to: "2032-01-06",
  });
});

it("offers standalone tasks without a plan, deadline or meeting link and switches topics by identity", async () => {
  await launch({ ...topic, topics: [...topic.topics, { id: "another", title: "Studio" }] });
  const select = element<HTMLSelectElement>("topics");
  select.value = "another";
  select.dispatchEvent(new Event("change"));
  await click("new-task");
  edit("task", "Lights");
  await click("save-action", {
    ...topic,
    tasks: linked.tasks,
    occurrences: [{ ...linked.occurrences[0], planned: [], due: null }],
  });
  expect(last().command).toMatchObject({
    kind: "task",
    topicId: "another",
    action: { title: "Lights", planned: [], due: null },
  });
  expect(element("planned-days").textContent).toBe("No plan");
  expect(element("due-date").textContent).toBe("No deadline");
  expect(element("source-reply").hidden).toBe(true);
  expect(element("move-form").hidden).toBe(true);
});

it("reopens a bound workspace, saves a verified backup and keeps drafts on preview cancellation", async () => {
  await launch(topic);
  await click("new-window");
  expect(last().kind).toBe("newWindow");
  await click("refresh", topic);
  await click("backup");
  await click("backup", { revision: 1, time: null, location: "Cove.daymark-backup" });
  expect(element("status").textContent).toContain(
    "Verified revision 1 · Time unavailable · Cove.daymark-backup",
  );
  edit("meeting", "Unsent");
  await click("preview", preview);
  expect(element("mode").textContent).toBe("Read only");
  expect(element("topic-form").hidden).toBe(true);
  expect(element("target").textContent).toBe("Studio/Cove.daymark · Revision 7");
  expect(element("changes").textContent).toContain("1 added");
  element("actions").querySelector("button")!.click();
  expect(element("move-form").hidden).toBe(true);
  await click("save-copy");
  expect(element("confirmation").hidden).toBe(false);
  await click("cancel");
  await click("cancel-preview");
  expect(element<HTMLInputElement>("meeting").value).toBe("Unsent");
  element("meeting").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await click("close");
  expect(element("warning").textContent).toContain("discard");
  await click("confirm-replace");
  expect(document.activeElement!.id).toBe("create");
});

it("allows startup cancellation and an independent restore without a live target", async () => {
  await launch();
  await click("open");
  await click("restore");
  await click("restore", { ...preview, differences: undefined });
  expect(element("replace").hidden).toBe(true);
  await click("cancel-preview");
  expect(document.activeElement!.id).toBe("restore");
  await click("restore", preview);
  await click("save-copy");
  expect(element("review").hidden).toBe(false);
  await click("save-copy", { ...linked, repositoryId: "copy" });
  expect(element("file-name").dataset.id).toBe("copy");
});

it("confirms replacement separately and reports the protective backup", async () => {
  await launch(topic);
  await click("preview", { ...preview, targetRevision: undefined });
  expect(element("replace").hidden).toBe(true);
  await click("cancel-preview");
  await click("preview", preview);
  await click("replace");
  expect(last().kind).toBe("preview");
  invoke.mockRejectedValueOnce("target_changed");
  await click("confirm-replace");
  expect(element("review").hidden).toBe(false);
  expect(element("status").textContent).toContain("target changed");
  await click("cancel-preview");
  await click("preview", preview);
  await click("replace");
  await click("confirm-replace", { ...linked, safetyBackup: "Cove-safe.daymark-backup" });
  expect(last().kind).toBe("replace");
  expect(element("status").textContent).toContain("Cove-safe.daymark-backup");
});

it("opens a read-only older schema and upgrades only by explicit request", async () => {
  await launch();
  await click("open", { ...topic, writable: false, canUpgrade: true });
  expect(element("empty-title").textContent).toContain("No meetings");
  expect(element("new-task").hidden).toBe(true);
  await click("upgrade");
  await click("upgrade", { ...topic, safetyBackup: "Pre-upgrade.daymark-backup" });
  expect(element("status").textContent).toContain("Pre-upgrade");
  edit("meeting", "Draft");
  edit("meeting", "");
  await click("close");
  expect(last().kind).toBe("close");
});

it("retains a typed German day on failure and sends an ISO day after correction", async () => {
  await launch(topic);
  await click("new-task");
  edit("task", "Lights");
  edit("plan", "31.02.2032");
  edit("deadline", "07.01.2032");
  await click("save-action");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(element("status").textContent).toContain("DD.MM.YYYY");
  await click("new-meeting");
  await click("new-task");
  expect(element<HTMLInputElement>("plan").value).toBe("31.02.2032");
  edit("plan", "02.01.2032");
  const button = element("plan").parentElement!.querySelector("button")!;
  expect(button.getAttribute("aria-label")).toBe("Plan for · Open calendar");
  const calendar = button.nextElementSibling as HTMLInputElement;
  calendar.showPicker = vi.fn();
  button.click();
  expect(calendar.showPicker).toHaveBeenCalledOnce();
  expect(calendar.value).toBe("2032-01-02");
  calendar.showPicker = () => {
    throw Error();
  };
  button.click();
  expect(document.activeElement).toBe(calendar);
  calendar.value = "2032-01-05";
  calendar.dispatchEvent(new Event("change"));
  expect(document.activeElement).toBe(element("plan"));
  expect(element<HTMLInputElement>("plan").value).toBe("05.01.2032");
  await click("save-action", linked);
  expect(last().command.action).toMatchObject({ planned: ["2032-01-05"], due: "2032-01-07" });
});

it("shows a first topic created in another window without losing the unsent topic", async () => {
  await launch(empty);
  edit("topic", "Unsent");
  await click("refresh", topic);
  expect(element<HTMLSelectElement>("topics").value).toBe("job");
  expect(element<HTMLInputElement>("topic").value).toBe("Unsent");
});

// Same synthetic one-pixel fixture used by the Rust command adapter tests.
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const file = new ClipboardFile([pixel], "pixel.png", { type: "image/png" });

/**
 * Deliver synthetic file data through an ordinary paste event, without clipboard permissions.
 * @param files - Synthetic files to present to the title input.
 * @returns Whether the handler consumed the paste.
 */
async function paste(...files: ClipboardFile[]): Promise<boolean> {
  const event = new Event("paste", { cancelable: true, bubbles: true });
  Object.defineProperty(event, "clipboardData", { value: { files } });
  element("task").dispatchEvent(event);
  await settle();
  return event.defaultPrevented;
}

it("checks file count, MIME type, size and PNG signature without consuming ordinary text paste", async () => {
  await openReplyAction();
  expect(element("task").dispatchEvent(new Event("paste", { cancelable: true }))).toBe(true);
  expect(await paste()).toBe(false);
  for (const values of [
    [file, file],
    [new ClipboardFile([pixel], "not.png", { type: "image/jpeg" })],
    [new ClipboardFile([new Uint8Array(1024 * 1024 + 1)], "large.png", { type: "image/png" })],
    [new ClipboardFile(["not a PNG"], "empty.png", { type: "image/png" })],
    [new ClipboardFile([new Uint8Array(64)], "invalid.png", { type: "image/png" })],
  ]) {
    expect(await paste(...values)).toBe(true);
    expect(element("status").textContent).toContain("Paste a single PNG");
    expect(element("image-pending").hidden).toBe(true);
  }
  expect(await paste(file)).toBe(true);
  expect(element("image-pending").hidden).toBe(false);
  await paste(file);
  expect(element("status").textContent).toContain("Remove the current image");
  await click("close");
  expect(element("confirmation").hidden).toBe(false);
  await click("cancel");
  await click("remove-image");
  expect(document.activeElement).toBe(element("task"));
  expect(element("image-pending").hidden).toBe(true);
  await click("close");
  expect(last().kind).toBe("close");
});

it("retains a pending PNG on host errors and preview, then renders only the committed metadata", async () => {
  await openReplyAction();
  edit("task", "Lights");
  await paste(file);
  invoke.mockRejectedValueOnce("storage_error");
  await click("save-action");
  expect(element("image-pending").hidden).toBe(false);
  await click("preview", preview);
  await click("cancel-preview");
  expect(element("image-pending").hidden).toBe(false);
  await click("refresh", notes);
  expect(element("image-pending").hidden).toBe(false);
  const hash = createHash("sha256").update(pixel).digest("hex");
  const saved = { ...linked, images: [{ taskId: "task", hash, size: pixel.length }] };
  invoke.mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
  await click("save-action");
  const image = invoke.mock.calls.at(-2)![1].request.command.imagePng;
  expect(createHash("sha256").update(Buffer.from(image, "base64")).digest("hex")).toBe(hash);
  expect(element("image-hash").textContent).toBe(hash);
  expect(element("image-size").textContent).toBe(pixel.length + " bytes");
  expect(document.body.textContent?.includes(image)).toBe(false);
  await click("source-reply");
  expect(element("image-pending").hidden).toBe(true);
});

it("opens a task-only topic and does not invent a meeting link", async () => {
  await launch({ ...topic, tasks: linked.tasks, occurrences: linked.occurrences, writable: false });
  expect(element("action-name").textContent).toBe("Lights");
  expect(element("source-reply").hidden).toBe(true);
});

it("distinguishes a meeting-only link from a reply when the agenda has no answer", async () => {
  await launch(topic);
  edit("meeting", "Standup");
  await enter("meeting", standup);
  edit("add-point", "Unanswered");
  const point = { id: "point", meetingId: first.id, text: "Unanswered" };
  await enter("add-point", { ...standup, revision: 3, points: [point] });
  expect(last().command.edit).toMatchObject({ kind: "point", meetingId: first.id, text: point.text });
  expect(last().command.edit.reply).toBeUndefined();
  expect(element("saved-reply")).toBeNull();
  expect(element("action-form").hidden).toBe(true);
  await click("refresh", {
    ...linked,
    meetings: [first],
    points: [point],
    replies: [],
    links: [{ ...linked.links[0], meetingId: first.id, replyId: null }],
  });
  element("actions").querySelector("button")!.click();
  expect(element("source-reply").textContent).toBe("Go to meeting");
  await click("source-reply");
  expect(document.activeElement!.id).toBe("meeting-name");
});

it("opens a copy only after explicit draft discard and a successful destination selection", async () => {
  await launch(topic);
  edit("meeting", "Unsent");
  await click("preview", {
    ...preview,
    snapshot: empty,
    target: undefined,
    counts: { other: 1 },
    differences: [{ table: "other", added: 1, removed: 0, changed: 0 }],
  });
  expect(element("target").textContent).toContain(topic.fileName);
  expect(element("empty-title").textContent).toBe("No topics in this repository.");
  expect(element("changes").textContent).toContain("Records");
  await click("save-copy");
  expect(last().kind).toBe("preview");
  await click("confirm-replace", { ...empty, repositoryId: "independent" });
  expect(last().kind).toBe("copy");
  expect(element("file-name").dataset.id).toBe("independent");
});

it("keeps backup commands in a keyboard-dismissible file menu", async () => {
  await launch(topic);
  const menu = element<HTMLDetailsElement>("file-actions");
  const trigger = element("file-options");
  trigger.click();
  expect(menu.open).toBe(true);
  element("preview").focus();
  element("preview").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(trigger);
  expect(menu.open).toBe(false);
  trigger.click();
  element("topic").focus();
  expect(menu.open).toBe(false);
  trigger.click();
  await click("backup");
  expect(menu.open).toBe(false);
  expect(last().kind).toBe("backup");
});
