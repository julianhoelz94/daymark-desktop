/** @file Ordered questions, their replies and cross-topic references in a saved meeting. */
import { mentionText } from "./mention-data";
import type { Workspace } from "./bridge";
import { protectReply } from "./orphan";
import { icon } from "./symbol";
import { control, writer } from "./agenda-fields";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { text } from "./labels";

/** A question from the currently displayed meeting. */
type Point = Workspace["points"][number];
/** A response belonging to one particular question. */
type Reply = Workspace["replies"][number];

/**
 * Preserve the first reply's original focus target and address every other reply by ID.
 * @param data - Current repository snapshot.
 * @param replyId - Exact link endpoint.
 * @returns The focusable element for this reply.
 */
export function focusReply(data: Workspace, replyId: string): string {
  const reply = data.replies.find((r) => r.id === replyId)!;
  const meeting = data.points.find((p) => p.id === reply.pointId)!.meetingId;
  const pointIds = new Set(data.points.filter((p) => p.meetingId === meeting).map((p) => p.id));
  const first = data.replies.find((r) => pointIds.has(r.pointId));
  return first?.id === replyId ? "saved-reply" : "reply-" + replyId;
}

/**
 * Use native headings and paragraphs so replies are read in point order.
 * @param parent - Accessible region.
 * @param id - Stable plain-text target.
 * @param value - Untrusted content.
 * @param key - Underlying row identity.
 */
function paragraph(parent: HTMLElement, id: string, value: string, key: string): void {
  const node = document.createElement("p");
  node.tabIndex = -1;
  node.id = id;
  node.dataset.id = key;
  node.textContent = value;
  parent.append(node);
}

/**
 * Apply one order change or removal and focus a surviving control after commit.
 * @param editor - Current draft scope.
 * @param edit - Exact operation and identifiers.
 * @param focus - Remaining destination.
 */
function change(editor: Editor, edit: Record<string, string>, focus: string): void {
  void run(async () => {
    await editor.drafts.commit({ kind: "agenda", edit });
    editor.writing = focus.startsWith("add-reply-") ? focus : "";
    editor.paint(focus);
  });
}

/**
 * A linked reply remains editable. Guard drafts and backlinks against accidental deletion.
 * @param editor - Current window.
 * @param region - Answer in the reading order.
 * @param reply - Existing saved answer.
 */
function answerTools(editor: Editor, region: HTMLElement, reply: Reply): void {
  const id = reply.id;
  const edit = {
    kind: "reply",
    meetingId: editor.selected,
    pointId: reply.pointId,
    replyId: id,
  };
  const back = focusReply(editor.drafts.data, id);
  writer(editor, region.querySelector("p")!, {
    id: "reply-text-" + id,
    owner: id,
    title: text("reply"),
    value: reply.text,
    back,
    advance: editor.continuing === "reply-text-" + id ? "add-reply-" + reply.pointId : back,
    edit,
  });
  const add = control(region, "link-reply-" + id, "newLinkedAction", () => {
    editor.writing = "";
    editor.actionReply = id;
    editor.reply = id;
    editor.paint("task");
  });
  icon(add, "M14 4H5v15h15v-8M8 11l3 3L21 4");
  const data = editor.drafts.data;
  const topicId = data.meetings.find((m) => m.id === editor.selected)!.topicId;
  add.hidden = !!data.topics.find((t) => t.id === topicId)?.archived;
  if (editor.drafts.data.links.some((link) => link.replyId === id)) return;
  const remove = control(region, "remove-reply-" + id, "removeReply", () => {
    if (protectReply(editor, id)) return;
    if (editor.drafts.hasDraft("action-form", id) || editor.drafts.image(id)) {
      editor.actionReply = id;
      editor.writing = "";
      editor.reply = id;
      editor.paint("task");
      status(text("pendingReply"), true);
      return;
    }
    if (editor.drafts.hasDraft("agenda-reply-text-" + id, id)) {
      editor.writing = "reply-text-" + id;
      editor.paint(editor.writing);
      status(text("pendingReply"), true);
      return;
    }
    change(editor, { ...edit, kind: "removeReply" }, "add-reply-" + reply.pointId);
  });
  icon(remove, "M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7");
}

/**
 * Render one response directly after its question and previous replies.
 * @param editor - Active workspace.
 * @param row - Owning question.
 * @param reply - Saved response.
 * @param number - Local answer number within this question.
 */
function answer(editor: Editor, row: HTMLElement, reply: Reply, number: number): void {
  const region = document.createElement("div");
  region.className = "agenda-answer";
  region.id = "reply-" + reply.id;
  region.tabIndex = -1;
  const heading = document.createElement("h4");
  heading.className = "sr-only";
  heading.textContent = text("agendaAnswer", { number });
  region.append(heading);
  row.append(region);
  const target = focusReply(editor.drafts.data, reply.id);
  paragraph(region, target === "saved-reply" ? target : "answer-" + reply.id, reply.text, reply.id);
  if (editor.drafts.data.writable) answerTools(editor, region, reply);
}

/**
 * Attach point editing and adjacent movement. The response list is always keyed to the point.
 * @param editor - Current window.
 * @param row - Question section.
 * @param point - Original question and identity.
 * @param position - Zero-based position.
 * @param size - Total number of questions.
 */
function pointTools(
  editor: Editor,
  row: HTMLElement,
  point: Point,
  position: number,
  size: number,
): void {
  const target = { meetingId: point.meetingId, pointId: point.id };
  writer(editor, row.querySelector("p")!, {
    id: "point-text-" + point.id,
    owner: point.id,
    title: text("point"),
    value: point.text,
    back: row.id,
    advance: "add-reply-" + point.id,
    edit: { kind: "point", ...target },
  });
  for (const direction of ["up", "down"]) {
    if (direction === "up" ? position === 0 : position === size - 1) continue;
    const move = control(
      row,
      "move-" + direction + "-" + point.id,
      direction === "up" ? "movePointUp" : "movePointDown",
      () => {
        change(editor, { kind: "movePoint", direction, ...target }, row.id);
      },
    );
    icon(move, direction === "up" ? "M12 20V4m-6 6 6-6 6 6" : "M12 4v16m6-6-6 6-6-6");
  }
}

/**
 * Show existing tasks discussed on this agenda, including tasks in another topic.
 * @param editor - Repository view.
 * @param row - Current question.
 * @param point - Exact agenda point.
 */
function references(editor: Editor, row: HTMLElement, point: Point): void {
  const data = editor.drafts.data;
  const links = data.links.filter((link) => link.kind === "agenda" && link.pointId === point.id);
  for (const link of links) {
    const task = data.tasks.find((t) => t.id === link.taskId)!;
    const button = control(row, "discuss-" + point.id + "-" + task.id, "task", () =>
      editor.openRecord("action", task.id),
    );
    button.textContent = mentionText(data, task.title);
    button.className = "link";
  }
}

/**
 * Append one question with its accessible heading, responses and new reply editor.
 * @param editor - Current workspace.
 * @param point - Saved question.
 * @param position - Display order within this meeting.
 * @param size - Number of questions in the meeting.
 * @returns Whether the question is unanswered.
 */
function question(editor: Editor, point: Point, position: number, size: number): boolean {
  const data = editor.drafts.data;
  const replies = data.replies.filter((reply) => reply.pointId === point.id);
  const pending = point.awaitingReply ?? !replies.length;
  const row = document.createElement("section");
  row.className = "agenda-row";
  row.id = "point-" + point.id;
  row.dataset.id = point.id;
  row.dataset.waiting = String(pending);
  row.tabIndex = -1;
  const heading = document.createElement("h3");
  heading.className = "sr-only";
  heading.textContent = text("agendaPoint", { number: position + 1 });
  if (pending) heading.textContent += " · " + text("agendaWaiting");
  const ordinal = document.createElement("span");
  ordinal.className = "agenda-ordinal";
  ordinal.setAttribute("aria-hidden", "true");
  ordinal.textContent = String(position + 1).padStart(2, "0");
  row.append(heading, ordinal);
  element("agenda-list").append(row);
  paragraph(row, position === 0 ? "saved-point" : "question-" + point.id, point.text, point.id);
  references(editor, row, point);
  if (data.writable) pointTools(editor, row, point, position, size);
  replies.forEach((reply, index) => answer(editor, row, reply, index + 1));
  if (data.writable) {
    const id = "add-reply-" + point.id;
    const trigger = control(row, "compose-reply-" + point.id, "replyPrompt", () => {});
    if (!pending) icon(trigger, "M10 6l-6 6 6 6M4 12h10q6 0 6 6");
    trigger.setAttribute("aria-label", text("agendaRespond", { number: position + 1 }));
    const start = document.createElement("p");
    start.id = "reply-start-" + point.id;
    start.hidden = true;
    row.append(start);
    writer(editor, start, {
      id,
      owner: point.id,
      title: text("replyPrompt"),
      value: "",
      back: row.id,
      trigger: trigger.id,
      advance: id,
      edit: { kind: "reply", meetingId: point.meetingId, pointId: point.id },
    });
    trigger.hidden = editor.writing === id || !start.hidden;
  } else if (pending) {
    const waiting = document.createElement("p");
    waiting.className = "agenda-waiting";
    waiting.setAttribute("aria-hidden", "true");
    waiting.textContent = text("agendaWaiting");
    row.append(waiting);
  }
  return pending;
}

/**
 * Draw the entire discussion, keeping the previous empty state for meetings without answers.
 * @param editor - Shared workspace.
 */
export function discussion(editor: Editor): void {
  const points = editor.drafts.data.points.filter((point) => point.meetingId === editor.selected);
  let pending = 0;
  points.forEach((point, index) => {
    if (question(editor, point, index, points.length)) pending++;
  });
  const summary = element("awaiting-summary");
  summary.className = "sr-only";
  summary.textContent = text("agendaCount", { number: pending });
  if (pending) {
    const count = document.createElement("span");
    count.className = "agenda-count";
    count.setAttribute("aria-hidden", "true");
    count.textContent = text("unanswered", { number: pending });
    summary.after(count);
  }
  element("discussion").hidden =
    !points.length && editor.writing !== "add-point" && element("point-start").hidden;
}
