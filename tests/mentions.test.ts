/** @file Inline references and reverse links in two independent synthetic workspaces. */
// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { Editor } from "../native-ui/editor";
import { element, workspace } from "../native-ui/elements";
import { bindMentions, mentionText, mount, renderMentions } from "../native-ui/mention";
import { catalog, inline, parts } from "../native-ui/mention-data";
import { openResource } from "../native-ui/resources";

const invoke = vi.fn();
const html = readFileSync("native-ui/index.html", "utf8");
const doc = new DOMParser().parseFromString(html, "text/html");
const repository = randomUUID();
const other = randomUUID();
const meeting = randomUUID();
const task = randomUUID();
const resource = randomUUID();
const point = randomUUID();
const reply = randomUUID();
const work = `@[Cover](daymark://${repository}/task/${task})`;
const note = `@[Workshop](daymark://${repository}/note/${meeting})`;
const file = `@[Swatch](daymark://${repository}/resource/${resource})`;
const question = `@[Paper?](daymark://${repository}/point/${point}/${meeting})`;
const answer = `@[Cotton](daymark://${repository}/reply/${reply}/${meeting})`;
const event = `@[Workshop](daymark://${repository}/meeting/${meeting})`;

beforeEach(() => {
  document.body.replaceChildren(
    ...Array.from(doc.body.children, (child) => document.importNode(child, true)),
  );
  invoke.mockReset();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("offline fixture");
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Create an independent data set. @returns Local-only meeting, tasks, note and snippet. */
function sample(): Workspace {
  return {
    repositoryId: repository,
    fileName: "Proof.daymark",
    schemaVersion: 5,
    revision: 8,
    writable: true,
    topicIds: ["paper", "ink"],
    topics: [
      { id: "paper", title: "Paper" },
      { id: "ink", title: "Ink" },
    ],
    meetings: [
      {
        id: meeting,
        topicId: "paper",
        title: "Workshop",
        note: "Before " + work + " and " + work,
        decision: "Decided " + file,
      },
    ],
    points: [{ id: point, meetingId: meeting, text: "Paper?" }],
    replies: [{ id: reply, pointId: point, text: "Cotton" }],
    tasks: [
      { id: "local", title: "Cover", topicId: "paper", status: "todo" },
      { id: task, title: "Cover", topicId: "ink", status: "todo" },
    ],
    occurrences: [{ id: "assignment", taskId: task, planned: [], due: null }],
    links: [],
    workflows: {
      resources: {
        items: [
          {
            id: resource,
            title: "Swatch",
            topicId: "ink",
            kind: "snippet",
            filename: null,
            hash: "sample",
            mime: "text/plain",
            size: 9,
          },
        ],
        links: [],
      },
      timeline: { days: 30, bin: [], events: [], completed: {} },
    },
  };
}

/** Mount an editor and rebuild the real native template on navigation.
 * @param data - Starting repository snapshot.
 * @returns The active editor.
 */
function open(data = sample()): Editor {
  const editor = new Editor(data, paint);
  /** Repaint the same window. @param focus - Requested destination. */
  function paint(focus?: string) {
    workspace();
    const first = editor.render();
    element(focus || first)?.focus();
  }
  paint();
  return editor;
}

/** Replace the editable text and broadcast the change.
 * @param input - Active composer.
 * @param value - Literal input.
 */
function type(input: HTMLTextAreaElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Send a keyboard event to one exact field.
 * @param input - Current target.
 * @param key - Physical key.
 * @param options - Modifier or IME state.
 * @returns Whether the event was left for normal editing.
 */
function press(input: HTMLElement, key: string, options: KeyboardEventInit = {}): boolean {
  return input.dispatchEvent(
    new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...options }),
  );
}

/** Get a specific visible control. @param selector - Static selector. @returns Matching button. */
function button(selector: string): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>(selector)!;
}

/** Wait for queued local command and redraw. */
async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("keeps literal text, email, IME input, cursor and unsaved content while choosing a duplicate by topic", async () => {
  vi.useFakeTimers();
  const editor = open();
  element("compose-note").click();
  const field = element<HTMLTextAreaElement>("meeting-note");
  for (const body of ["name@example.org", "@@", "@unknown", "@["]) {
    type(field, body);
    expect(element("mention-options")).toBeNull();
  }
  type(field, "Literal @");
  expect(press(field, "Escape")).toBe(false);
  type(field, "Literal @Cover");
  expect(element("mention-options")).toBeNull();
  expect(field.value).toBe("Literal @Cover");
  field.dispatchEvent(new Event("compositionstart"));
  field.value = "Literal @Cover, @Cover";
  field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  expect(element("mention-options")).toBeNull();
  field.dispatchEvent(new Event("compositionend"));
  await vi.advanceTimersByTimeAsync(1500);
  expect(invoke).not.toHaveBeenCalled();
  expect(element("mention-options").children).toHaveLength(2);
  expect(element("mention-options").textContent).toContain("Task · Ink");
  expect(press(field, "ArrowDown", { ctrlKey: true })).toBe(true);
  expect(press(field, "ArrowDown")).toBe(false);
  expect(press(field, "Enter")).toBe(false);
  expect(field.value).toBe("Literal @Cover, " + work + " ");
  expect(field.selectionStart).toBe(field.value.length);
  expect(editor.drafts.hasDraft("agenda-meeting-note", meeting)).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
  const updated = sample();
  updated.meetings[0].note = field.value.trim();
  invoke.mockResolvedValueOnce(updated);
  press(field, "Enter");
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke.mock.lastCall![1].request.command.edit.text).toContain(work);
  expect(element("note-body").textContent).toBe("Literal @Cover, @Cover");
});

it("supports paging, mouse selection in the middle of prose and stale candidate cancellation", () => {
  const editor = open();
  element("compose-point").click();
  const field = element<HTMLTextAreaElement>("add-point");
  bindMentions(editor, field);
  type(field, "@");
  expect(press(field, "ArrowUp")).toBe(false);
  expect(field.getAttribute("aria-activedescendant")).toBe("mention-option-6");
  press(field, "ArrowDown");
  expect(field.getAttribute("aria-activedescendant")).toBe("mention-option-0");
  expect(press(field, "ArrowLeft")).toBe(true);
  expect(element("mention-options")).toBeNull();
  field.value = "Try @Ink task after";
  field.setSelectionRange(13, 13);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const row = button('[role="option"]');
  expect(row.dispatchEvent(new MouseEvent("mousedown", { cancelable: true }))).toBe(false);
  row.click();
  expect(field.value).toContain("Try " + work);
  expect(field.value.endsWith("after")).toBe(true);
  type(field, "@Work");
  expect(press(field, "z")).toBe(true);
  field.setSelectionRange(1, 3);
  press(field, "Enter");
  expect(field.value).toBe("@Work");
  type(field, "@Swatch");
  editor.drafts.data = sample();
  press(field, "Enter");
  expect(field.value).toBe("@Swatch");
});

it("follows a renamed target and returns to the exact source once despite repeated references", () => {
  const data = sample();
  data.tasks[1].title = "Binding";
  const editor = open(data);
  const target = button("#note-body .mention-link");
  expect(target.textContent).toBe("@Binding");
  expect(target.title).toContain("Task · Ink");
  expect(press(target, "Enter")).toBe(true);
  expect(editor.writing).toBe("");
  target.click();
  expect(editor.selected).toBe(task);
  expect(editor.topic).toBe("ink");
  expect(element("action-name").textContent).toBe("Binding");
  const list = element("action-view").querySelector("details.mention-backlinks")!;
  expect(list.querySelectorAll("button")).toHaveLength(1);
  list.querySelector("button")!.click();
  expect(editor.selected).toBe(meeting);
  expect(document.activeElement?.id).toBe("note-body");
  expect(fetch).not.toHaveBeenCalled();
});

it("preserves the fallback in a second repository even with the same target ID", () => {
  const data = { ...sample(), repositoryId: other };
  const editor = open(data);
  expect(element("note-body").textContent).toContain("@Cover · Another repository");
  expect(button(".mention-link")).toBeNull();
  expect(catalog(data).sources.size).toBe(0);
  const host = element("note-body");
  const invalid = "me@example.com @[x](https://example.invalid/) <b>text</b>";
  renderMentions(editor, host, invalid);
  expect(host.innerHTML).toContain("&lt;b&gt;");
  expect(host.textContent).toBe(invalid);
  expect(mentionText(data, "literal")).toBe("literal");
  expect(mentionText(data, work)).toBe("@Cover");
  expect([...parts("@[broken](daymark://bad)")]).toEqual(["@[broken](daymark://bad)"]);
  expect(fetch).not.toHaveBeenCalled();
});

it("routes a deleted target through the checked timeline and a permanent gap through no command", async () => {
  const data = sample();
  data.tasks.pop();
  data.workflows!.timeline!.bin.push({
    kind: "task",
    id: task,
    revision: 7,
    name: "Cover",
    deleted: 1,
    expires: 9,
  });
  const editor = open(data);
  const restore = button("#note-body .mention-restore");
  expect(restore.textContent).toContain("Review deletion");
  invoke.mockResolvedValueOnce({ changes: [], canUndo: true, canRestore: false });
  restore.click();
  await settled();
  expect(invoke.mock.lastCall![1].request.command.query).toEqual({ kind: "compare", revision: 7 });
  expect(document.querySelector(".timeline")?.textContent).toContain("7");
  editor.drafts.data = sample();
  restore.click();
  expect(element("status").textContent).toContain("no longer available");
  const stale = sample();
  stale.tasks.pop();
  editor.drafts.data = stale;
  editor.paint();
  expect(element("note-body").textContent).toContain("@Cover · Unavailable");
  expect(button("#note-body .mention-link")).toBeNull();
});

it("reopens a resource outside the filter, previews its references and jumps to an answer", async () => {
  const editor = open();
  button("#decision-body .mention-link").click();
  const first = button(".resources-item");
  expect(first.dataset.id).toBe(resource);
  expect(document.activeElement).toBe(first);
  invoke.mockResolvedValueOnce({ payload: btoa(answer) });
  first.querySelectorAll("button")[1].click();
  await settled();
  button(".resources-preview .mention-link").click();
  expect(document.activeElement?.id).toBe("reply-" + reply);
  button("#decision-body .mention-link").click();
  button(".resources-item .mention-backlinks button").click();
  expect(document.activeElement?.id).toBe("decision-body");
  openResource(editor, "gone");
  expect(element("status").textContent).toContain("no longer available");
});

it("uses the current meeting for point, reply, note and meeting routing and recovery", () => {
  const data = sample();
  data.tasks[1].title = [question, answer, note, event].join(" ");
  const editor = open(data);
  for (const [index, focus] of [
    "point-" + point,
    "reply-" + reply,
    "note-body",
    "meeting-name",
  ].entries()) {
    editor.openRecord("action", task);
    element("action-name").querySelectorAll<HTMLButtonElement>("button")[index].click();
    expect(document.activeElement?.id).toBe(focus);
  }
  expect(inline(data, catalog(data).places.get("point/" + point)!)).toBe(question);
  expect(mentionText(data, "About " + question)).toBe("About @Paper?");
  const gone = sample();
  gone.meetings = [];
  gone.points = [];
  gone.replies = [];
  gone.workflows!.timeline!.bin.push({
    kind: "meeting",
    id: meeting,
    revision: 6,
    name: "Review",
    deleted: 1,
    expires: 9,
  });
  editor.drafts.data = gone;
  renderMentions(editor, element("note-body"), question + answer + note);
  expect(document.querySelectorAll(".mention-restore")).toHaveLength(3);
  gone.writable = false;
  renderMentions(editor, element("note-body"), question);
  expect(button(".mention-restore")).toBeNull();
  bindMentions(editor, document.createElement("textarea"));
  editor.drafts.data = { ...gone, schemaVersion: 4 };
  mount(editor);
});

it("replaces an Inbox backlink with the filed snippet without requesting attachment bytes", () => {
  const data = sample();
  const idea = {
    id: randomUUID(),
    body: "Study " + work,
    createdMs: 1,
    originId: null,
    originKind: null,
    filedId: null,
    filedKind: null,
  };
  data.workflows!.inbox = { items: [idea] };
  const editor = open(data);
  editor.openRecord("action", task);
  button(`[data-source="${idea.id}"]`).click();
  expect(element("inbox-body-" + idea.id).textContent).toBe("Study @Cover");
  button(".inbox-idea .mention-link").click();
  expect(editor.selected).toBe(task);
  const filed = sample();
  filed.workflows!.inbox = { items: [{ ...idea, filedId: resource, filedKind: "resource" }] };
  editor.drafts.data = filed;
  editor.paint();
  expect(button(`[data-source="${idea.id}"]`)).toBeNull();
  button(`[data-source="${resource}"]`).click();
  expect(button(".resources-item").dataset.id).toBe(resource);
  expect(invoke).not.toHaveBeenCalled();
  const empty = sample();
  empty.workflows = undefined;
  empty.meetings[0].note = "";
  empty.meetings[0].decision = "";
  expect(catalog(empty).sources.size).toBe(0);
});

it("defers paragraph autosave during a command dialog and restores the original selection", async () => {
  vi.useFakeTimers();
  const data = sample();
  data.workflows!.inbox = { items: [] };
  const editor = open(data);
  element("compose-note").click();
  const field = element<HTMLTextAreaElement>("meeting-note");
  type(field, "Keep selected text");
  field.setSelectionRange(5, 13, "backward");
  element("capture-open").click();
  const panel = element<HTMLDialogElement>("capture-dialog");
  expect(panel.open).toBe(true);
  await vi.advanceTimersByTimeAsync(1300);
  expect(invoke).not.toHaveBeenCalled();
  expect(editor.drafts.hasDraft("agenda-meeting-note", meeting)).toBe(true);
  const capture = element<HTMLTextAreaElement>("capture-idea");
  type(capture, "@Cover");
  press(capture, "Escape");
  expect(panel.open).toBe(true);
  expect(capture.value).toBe("@Cover");
  press(capture, "Escape");
  expect(panel.isConnected).toBe(false);
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
    5,
    13,
    "backward",
  ]);
  expect(field.value).toBe("Keep selected text");
});
