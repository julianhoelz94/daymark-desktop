/** @file Edit a saved task without replacing the plans or status of its other occurrences. */
import type { Occurrence, TaskStatus } from "../src/entities/commands";
import { focusReply } from "./agenda-rows";
import { encode } from "./attachment";
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { text, calendarDay, type Label } from "./labels";
import { button, change, commit, dateForm, node, priorities, save, statuses } from "./week-controls";
import { today } from "./week-days";
import { commands, setStatus } from "./taskflow-control";
import { review } from "./taskflow-scope";
import { meetingLinks } from "./planner-links";

/**
 * Restore the original day after merging two plans. The surviving destination is never removed.
 * @param editor - Current task editor.
 * @param occurrence - Instance whose plans were merged.
 * @param from - Former source day.
 */
export async function restorePlan(editor: Editor, occurrence: Occurrence, from: string): Promise<void> {
  await commit(editor, change(occurrence, "plan", from));
  editor.paint();
  status(text("weekRestored"));
}

/**
 * Select a single preference without resubmitting its neighbors.
 * @param id - Stable control ID.
 * @param name - Localized field name.
 * @param choices - Stored values and their label keys.
 * @param current - Stored value.
 * @param update - Save only the changed value.
 * @returns Labelled field.
 */
function setting(
  id: string,
  name: Label,
  choices: Record<string, Label>,
  current: string,
  update: (value: string) => void,
): HTMLLabelElement {
  const label = node("label", text(name));
  const select = node("select");
  select.id = id;
  for (const [key, title] of Object.entries(choices)) select.add(new Option(text(title), key));
  select.value = current;
  select.onchange = () => {
    const value = select.value;
    select.value = current;
    update(value);
  };
  label.append(select);
  return label;
}

/**
 * Keep occurrence status distinct from task priority and focus.
 * @param editor - Active workspace.
 * @param occurrence - Instance being edited.
 * @param host - Task editor.
 */
function settings(editor: Editor, occurrence: Occurrence, host: HTMLElement): void {
  const task = editor.drafts.data.tasks.find((row) => row.id === occurrence.taskId)!;
  const group = node("div", "", "week-tools");
  const focus = button(
    text("weekFocus"),
    () => save(editor, occurrence, "focus", !task.focus, "week-focus"),
    "week-focus",
  );
  focus.setAttribute("aria-pressed", String(Boolean(task.focus)));
  group.append(
    setting("week-status", "weekStatus", statuses, occurrence.status ?? task.status, (value) =>
      setStatus(editor, occurrence, value as TaskStatus, "week-status"),
    ),
    setting(
      "week-priority",
      "weekPriority",
      Object.fromEntries(priorities.entries()),
      String(task.priority ?? 0),
      (value) => save(editor, occurrence, "priority", Number(value), "week-priority"),
    ),
    focus,
  );
  host.append(group);
}

/**
 * Separate forms preserve independent drafts while another date is saved.
 * @param editor - Active workspace.
 * @param occurrence - Instance whose calendar is editable.
 * @param host - Task editor.
 */
function dates(editor: Editor, occurrence: Occurrence, host: HTMLElement): void {
  const group = node("div", "", "week-tools");
  for (const day of occurrence.planned) {
    const remove = button(calendarDay(day) + " ×", () =>
      save(editor, occurrence, "unplan", day, "week-add"),
    );
    remove.setAttribute("aria-label", text("weekRemove", { day: calendarDay(day) }));
    group.append(remove);
  }
  host.append(group);
  dateForm(host, "week-add", "plan", "weekAdd");
  editor.drafts.bind(
    "week-add-form",
    occurrence.id,
    (v) => change(occurrence, "plan", isoDay(v["week-add"])),
    () => {},
    () => editor.paint("week-add"),
  );
  const due = dateForm(host, "week-due", "deadline", "weekDeadline", calendarDay(occurrence.due ?? ""));
  if (occurrence.due)
    due.append(
      button(
        text("weekClear"),
        () => {
          const field = element<HTMLInputElement>("week-due");
          field.value = "";
          field.dispatchEvent(new Event("input", { bubbles: true }));
          due.requestSubmit();
        },
        "week-clear",
      ),
    );
  editor.drafts.bind(
    "week-due-form",
    occurrence.id,
    (v) => change(occurrence, "deadline", v["week-due"] ? isoDay(v["week-due"]) : null),
    () => {},
    () => editor.paint("week-due"),
  );
}

/**
 * Include dated meeting context and let the user follow exact agenda or reply identities.
 * @param editor - Active workspace.
 * @param id - Stable task ID.
 * @param host - Detail region.
 */
export function links(editor: Editor, id: string, host: HTMLElement): void {
  const data = editor.drafts.data;
  for (const link of data.links.filter((item) => item.taskId === id)) {
    const meeting = data.meetings.find((row) => row.id === link.meetingId)!;
    const label = [
      text(link.kind === "agenda" ? "weekAgenda" : "weekAction"),
      calendarDay(meeting.day ?? ""),
      meeting.title,
    ]
      .filter(Boolean)
      .join(" · ");
    const control = button(label, () => {
      editor.reply = link.replyId ?? "";
      const focus = link.replyId
        ? focusReply(data, link.replyId)
        : link.pointId
          ? "point-" + link.pointId
          : "meeting-name";
      editor.openRecord("meeting", meeting.id, focus);
    });
    control.className = "link";
    host.append(control);
  }
}

/**
 * Add one bounded PNG to an existing task or unlink only the reviewed hash.
 * @param editor - Active workspace.
 * @param occurrence - Exact task owner.
 * @param host - Writable attachment area.
 */
function attachment(editor: Editor, occurrence: Occurrence, host: HTMLElement): void {
  const image = editor.drafts.data.images?.find((item) => item.taskId === occurrence.taskId);
  if (image) {
    host.append(
      button(text("weekDetach"), () => save(editor, occurrence, "detach", image.hash), "week-detach"),
    );
    return;
  }
  const label = node("label", text("weekAttach"));
  const file = node("input");
  file.type = "file";
  file.id = "week-png";
  file.accept = "image/png";
  file.onchange = () =>
    run(async () => {
      const png = file.files?.[0];
      if (!png) return;
      const payload = await encode(png);
      await commit(editor, change(occurrence, "attach", payload));
      editor.paint("week-detach");
      status(text("saved"));
    });
  label.append(file, node("small", text("weekPngHint")));
  host.append(label);
}

/**
 * Require separate confirmation before hiding a task and all its occurrences.
 * @param editor - Active workspace.
 * @param occurrence - Target instance.
 * @param host - Task detail footer.
 */
function deletion(editor: Editor, occurrence: Occurrence, host: HTMLElement): void {
  if (editor.drafts.data.workflows?.taskflow) {
    const remove = button(text("weekDelete"), () => review(editor, occurrence, "delete"), "week-delete");
    remove.className = "danger";
    host.append(remove);
    return;
  }
  const warning = node("div", "", "week-tools");
  const cancel = button(text("cancel"), () => {
    warning.hidden = true;
    remove.focus();
  });
  const confirm = button(
    text("weekConfirm"),
    () => save(editor, occurrence, "delete", true),
    "week-delete-confirm",
  );
  warning.append(node("p", text("weekDeleteWarning")), cancel, confirm);
  warning.hidden = true;
  const remove = button(
    text("weekDelete"),
    () => {
      warning.hidden = false;
      cancel.focus();
    },
    "week-delete",
  );
  remove.className = confirm.className = "danger";
  host.append(remove, warning);
}

/**
 * Extend the saved task with individual edits and a route back to a visible week.
 * @param editor - Current view.
 * @param occurrence - Occurrence selected by identity or the first for ordinary tasks.
 */
export function editWeek(editor: Editor, occurrence: Occurrence): void {
  const host = element("week-edit");
  const show = button(
    text("weekShow"),
    () => {
      const day = occurrence.planned[0] ?? occurrence.due ?? today();
      editor.calendar.anchor = day;
      editor.calendar.card = undefined;
      if ([0, 6].includes(new Date(day + "T12:00:00Z").getUTCDay())) editor.calendar.workdays = false;
      editor.show("week");
    },
    "week-show",
  );
  host.append(show);
  if (occurrence.originalKey)
    host.append(node("span", text("weekRepeat", { key: occurrence.originalKey })));
  const data = editor.drafts.data;
  if (data.workflows?.planner) {
    const task = data.tasks.find((item) => item.id === occurrence.taskId)!;
    const topic = data.topics.find((item) => item.id === task.topicId)!;
    meetingLinks(editor, { task, topic, occurrence }, host);
  } else links(editor, occurrence.taskId, host);
  commands(editor, host, occurrence);
  if (!editor.drafts.data.writable) return;
  dates(editor, occurrence, host);
  settings(editor, occurrence, host);
  attachment(editor, occurrence, host);
  deletion(editor, occurrence, host);
}
