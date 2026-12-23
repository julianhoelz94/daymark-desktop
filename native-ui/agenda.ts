/** @file Create dated meetings and render a document with one active editing position. */
import { mentionText } from "./mention-data";
import { glyph, icon } from "./symbol";
import { writer } from "./agenda-fields";
import { autosave } from "./agenda-input";
import { discussion } from "./agenda-rows";
import { dateField, isoDay } from "./date-field";
import type { Editor } from "./editor";
import { element } from "./elements";
import { calendarDay, text } from "./labels";

export { focusReply } from "./agenda-rows";

/**
 * Default to the user's local date even when the UTC date differs.
 * @returns A German-format day for the date control.
 */
function today(): string {
  const local = new Date();
  local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
  return calendarDay(local.toISOString().slice(0, 10));
}

/**
 * Start with an optional title. The first point becomes writable after local confirmation.
 * @param editor - Current workspace editor.
 * @returns Initial title control.
 */
export function meetingForm(editor: Editor): string {
  element("meeting-form").hidden = false;
  dateField("meeting-date", "meetingDate");
  element<HTMLInputElement>("meeting-date").value = today();
  const field = element<HTMLInputElement>("meeting");
  field.placeholder = text("agendaTitle");
  const redraw = autosave(editor, field, editor.topic, "new-meeting-title");
  let committed = false;
  editor.drafts.bind(
    "meeting-form",
    editor.topic,
    (v) => ({
      kind: "agenda",
      edit: {
        kind: "create",
        topicId: v["meeting-destination"] || editor.destination(),
        day: isoDay(v["meeting-date"]),
        title: v.meeting.trim() || undefined,
      },
    }),
    (result) => {
      editor.selected = result.meetings.at(-1)!.id;
      editor.view = "meeting";
      editor.actionReply = "";
      editor.reply = "";
      committed = true;
    },
    () => redraw("add-point", "rename", committed),
  );
  return "meeting";
}

/**
 * Keep general writing and decisions independent of questions and replies.
 * @param editor - Active meeting.
 * @param kind - Dedicated section in the meeting.
 * @param value - Current committed text.
 */
function writing(editor: Editor, kind: "note" | "decision", value: string): void {
  const area = element(kind);
  const title = text(kind === "note" ? "meetingNotes" : "meetingDecision");
  const heading = document.createElement("h3");
  heading.textContent = title;
  const body = document.createElement("p");
  body.tabIndex = -1;
  body.id = kind + "-body";
  body.textContent = value;
  body.hidden = !value;
  area.append(heading, body);
  const id = "meeting-" + kind;
  if (editor.drafts.data.writable)
    writer(editor, body, {
      id,
      value,
      title: text(kind === "note" ? "notePrompt" : "decisionPrompt"),
      owner: editor.selected,
      edit: { kind, meetingId: editor.selected },
      back: "meeting-name",
      trigger: "compose-" + kind,
      advance: kind === "note" ? "meeting-decision" : "add-point",
    });
  area.hidden = body.hidden && editor.writing !== id;
}

/**
 * Group tasks by their exact source. Older actions without a reply keep the meeting footer.
 * @param editor - Active meeting editor.
 */
function actions(editor: Editor): void {
  const data = editor.drafts.data;
  const links = data.links.filter(
    (link) => link.kind === "action" && link.meetingId === editor.selected,
  );
  const footer = element("links");
  const groups = new Map<HTMLElement, HTMLElement>();
  for (const link of links) {
    const source = element("reply-" + link.replyId) ?? footer;
    if (source === footer) footer.hidden = false;
    if (!groups.has(source)) {
      const group = groups.size ? document.createElement("div") : element("linked-actions");
      group.className = "agenda-links";
      source.append(group);
      groups.set(source, group);
    }
    const task = data.tasks.find((row) => row.id === link.taskId)!;
    const button = document.createElement("button");
    button.id = "agenda-action-" + task.id;
    button.dataset.id = task.id;
    const title = document.createElement("span");
    title.textContent = mentionText(data, task.title);
    button.append(glyph("M3 5v9h17m-5-5 5 5-5 5"), title);
    button.onclick = () => editor.openRecord("action", task.id);
    groups.get(source)!.append(button);
  }
}

/**
 * Show a task composer only for an explicitly selected reply.
 * @param editor - Current meeting editor.
 * @returns Default keyboard destination.
 */
function actionForm(editor: Editor): string {
  const data = editor.drafts.data;
  const points = data.points.filter((point) => point.meetingId === editor.selected);
  const reply = data.replies.find(
    (row) => row.id === editor.actionReply && points.some((p) => p.id === row.pointId),
  );
  if (!reply) return element(editor.writing)?.id || "meeting-name";
  const target = editor.taskForm(reply.id);
  if (target !== "task") return target;
  element("action-heading").textContent = text("agendaAction", {
    point: points.findIndex((p) => p.id === reply.pointId) + 1,
    reply: data.replies.filter((row) => row.pointId === reply.pointId).indexOf(reply) + 1,
  });
  const back = element("dismiss-action");
  back.hidden = false;
  back.onclick = () => {
    editor.actionReply = "";
    editor.paint("reply-" + reply.id);
  };
  return target;
}

/**
 * Bind direct editing to the title and the three insertion commands.
 * @param editor - Selected meeting.
 * @param title - Committed meeting name.
 */
function compose(editor: Editor, title: string): void {
  writer(editor, element("meeting-name"), {
    id: "rename",
    owner: editor.selected,
    value: title,
    title: text("meetingTitle"),
    edit: { kind: "rename" },
    back: "meeting-name",
    advance: "add-point",
  });
  const edit = element("title-edit");
  edit.hidden = editor.writing === "rename";
  icon(edit, "M4 16 16 4l4 4L8 20H4z M13 7l4 4");
  edit.onclick = () => element("meeting-name").click();
  element("compose-point").prepend(glyph("M5 12h14M12 5v14"));
  element("compose-note").prepend(glyph("M4 16 16 4l4 4L8 20H4z M13 7l4 4"));
  element("compose-decision").prepend(glyph("M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M8 12l3 3 5-6"));
  const start = element("point-start");
  start.hidden = true;
  writer(editor, start, {
    id: "add-point",
    owner: editor.selected,
    value: "",
    title: text("pointPrompt"),
    edit: { kind: "point", meetingId: editor.selected },
    trigger: "compose-point",
    back: "meeting-name",
    advance: "add-point",
  });
  element("compose").setAttribute("aria-label", text("noteTools"));
  const shortcuts = ["point", "note", "decision"];
  for (const [index, name] of shortcuts.entries()) {
    const item = element("compose-" + name);
    item.title = item.textContent + " · Ctrl+" + (index + 1) + " / ⌘" + (index + 1);
    item.setAttribute("aria-keyshortcuts", "Control+" + (index + 1) + " Meta+" + (index + 1));
  }
  element("meeting-view").onkeydown = (event) => {
    if (event.isComposing || event.altKey || event.shiftKey) return;
    if (!event.ctrlKey && !event.metaKey) {
      if (
        event.key === "/" &&
        !(event.target as Element).closest("input,textarea,select,[contenteditable]")
      ) {
        event.preventDefault();
        element("compose-point").focus();
      }
      return;
    }
    const kind = shortcuts[Number(event.key) - 1];
    if (kind) {
      event.preventDefault();
      element("compose-" + kind).click();
    }
  };
}

/**
 * Format a calendar day without crossing a time zone boundary. Keep the numeric date accessible.
 * @param day - ISO calendar day, absent on older documents.
 */
function stamp(day?: string | null): void {
  const area = element<HTMLTimeElement>("meeting-stamp");
  area.hidden = !day;
  if (!day) return;
  area.dateTime = day;
  element("meeting-day").textContent = calendarDay(day);
  const date = new Date(day + "T12:00Z");
  const weekday = document.createElement("span");
  weekday.textContent = date.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const number = document.createElement("b");
  number.textContent = String(date.getUTCDate());
  const month = document.createElement("em");
  month.textContent = date.toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  for (const part of [weekday, number, month]) {
    part.setAttribute("aria-hidden", "true");
    area.append(part);
  }
}

/**
 * Draw a saved meeting or its read-only preview. Match every relationship by ID.
 * @param editor - Window with an existing meeting selected.
 * @returns Focus target for the selected block, task or document heading.
 */
export function meeting(editor: Editor): string {
  const data = editor.drafts.data;
  const current = data.meetings.find((item) => item.id === editor.selected)!;
  element("meeting-view").hidden = false;
  element("meeting-name").textContent = current.title;
  element("meeting-name").dataset.id = current.id;
  stamp(current.day);
  if (data.workflows) {
    const commands = document.createElement("div");
    commands.id = "meeting-commands";
    element("meeting-stamp").parentElement!.after(commands);
  }
  const topic = data.topics.find((row) => row.id === current.topicId)!;
  element("meeting-topic").textContent = topic.title;
  element("meeting-topic").style.setProperty("--topic", topic.color ?? "var(--blue)");
  element("compose").hidden = !data.writable;
  if (data.writable) compose(editor, current.title);
  discussion(editor);
  writing(editor, "note", current.note ?? "");
  writing(editor, "decision", current.decision ?? "");
  actions(editor);
  return data.writable ? actionForm(editor) : "meeting-name";
}
