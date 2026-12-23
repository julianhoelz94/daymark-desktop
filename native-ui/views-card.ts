/** @file Use the same task controls and occurrence identity in every compact view. */
import { mentionText } from "./mention-data";
import type { TaskStatus } from "../src/entities/commands";
import type { Editor } from "./editor";
import { calendarDay, text } from "./labels";
import { glyph } from "./symbol";
import { openResources } from "./resources";
import { bindTaskMenu, setStatus } from "./taskflow-control";
import { button, node, priorities, statuses } from "./week-controls";
import { meetingLinks } from "./planner-links";
import { tint } from "./week-header";
import type { Row } from "./views-data";

/**
 * Open the exact instance without changing the displayed calendar range.
 * @param editor - Current tab.
 * @param record - Live, repository-local occurrence.
 * @param focus - Optional editing field.
 */
function open(editor: Editor, record: Row, focus?: string): void {
  editor.calendar.occurrence = record.occurrence.id;
  editor.calendar.card = undefined;
  editor.openRecord("action", record.task.id, focus);
}

/**
 * Mark date roles with text, including both labels when they coincide.
 * @param record - One scheduled or unscheduled row.
 * @param day - Optional single-date cell.
 * @returns Dated role labels, with tint applied separately by CSS.
 */
export function roles(record: Row, day?: string): HTMLElement {
  const meta = node("div", "", "views-roles");
  const { planned, due } = record.occurrence;
  if (!planned.length && !due) meta.append(text("unscheduled"));
  if (planned.length && (!day || planned.includes(day)))
    meta.append(
      node(
        "span",
        day ? text("planned") : text("viewsPlan", { date: planned.map(calendarDay).join(", ") }),
      ),
    );
  if (due && (!day || day === due))
    meta.append(
      node("span", day ? text("weekDue") : text("viewsDue", { date: calendarDay(due) }), "views-due"),
    );
  return meta;
}

/**
 * Route status through the shared parent and recurrence prompts.
 * @param editor - Active workspace.
 * @param record - Exact occurrence.
 * @returns Accessible status selector.
 */
function statusControl(editor: Editor, record: Row): HTMLElement {
  const status = node("select", "", "views-status");
  status.id = "views-status-" + record.occurrence.id;
  status.setAttribute(
    "aria-label",
    text("viewsState", { title: mentionText(editor.drafts.data, record.task.title) }),
  );
  for (const [key, label] of Object.entries(statuses)) status.add(new Option(text(label), key));
  status.value = record.status;
  status.onchange = () => {
    const value = status.value as TaskStatus;
    status.value = record.status;
    setStatus(editor, record.occurrence, value, status.id);
  };
  if (editor.view !== "board") return status;
  // The lane names the current state. Preserve native keyboard operation under the compact label.
  const move = node("label", text("viewsMove"), "views-move");
  move.title =
    text("viewsState", { title: mentionText(editor.drafts.data, record.task.title) }) +
    " · " +
    text(statuses[record.status]);
  move.append(glyph("M6 9l6 6 6-6"), status);
  return move;
}

/**
 * Preserve keyboard access to existing editors and exact linked meeting records.
 * @param editor - Tab providing the normal revision and ownership checks.
 * @param record - Task and occurrence for every action in this menu.
 * @returns Disclosure with independent, named buttons.
 */
function options(editor: Editor, record: Row): HTMLElement {
  const menu = node("details", "", "views-options");
  const toggle = node("summary", text(editor.view === "board" ? "viewsDetails" : "weekOpenActions"));
  toggle.setAttribute("aria-label", text("weekOpenActions"));
  toggle.title = text("weekOpenActions");
  menu.append(toggle);
  const data = editor.drafts.data;
  if (data.writable) {
    for (const [key, field] of [
      ["weekPlan", "week-add"],
      ["deadline", "week-due"],
      ["weekPriority", "week-priority"],
      ["weekFocus", "week-focus"],
      ["viewsEstimate", "views-estimate"],
    ] as const) {
      menu.append(button(text(key), () => open(editor, record, field)));
    }
  }
  menu.append(
    button(text("viewsFiles"), () => openResources(editor, { kind: "task", id: record.task.id })),
  );
  meetingLinks(editor, record, menu);
  return menu;
}

/**
 * Render one independent card with text-only labels and durable IDs.
 * @param editor - Active host-backed workspace.
 * @param record - The source row. No task is copied.
 * @returns Card for a board lane, day or review.
 */
export function card(editor: Editor, record: Row): HTMLElement {
  const { task, occurrence, topic, minutes } = record;
  const item = node("div", "", "views-card");
  item.dataset.id = task.id;
  item.dataset.occurrence = occurrence.id;
  item.dataset.status = record.status;
  tint(item, topic);
  const heading = node("div", "", "views-owner");
  if (editor.topic !== topic.id) heading.append(node("span", topic.title));
  if (task.priority) heading.append(node("span", text(priorities[task.priority]), "views-priority"));
  if (heading.childElementCount) item.append(heading);
  const title = button(mentionText(editor.drafts.data, task.title), () => open(editor, record));
  title.className = "views-name";
  item.append(title, roles(record));
  if (occurrence.originalKey)
    item.append(node("small", text("weekRepeat", { key: calendarDay(occurrence.originalKey) })));
  if (minutes !== undefined) item.append(node("small", text("viewsMinutes", { minutes })));
  if (task.focus) item.append(node("small", text("weekFocused")));
  if (editor.drafts.data.writable) {
    const controls = node("div", "", "views-controls week-card-controls");
    controls.append(statusControl(editor, record));
    item.append(controls);
    bindTaskMenu(editor, item, occurrence);
  } else item.append(node("small", text(statuses[record.status])));
  const footer = item.querySelector(".views-controls") ?? item;
  footer.append(options(editor, record));
  return item;
}
