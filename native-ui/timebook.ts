/** @file One daily total, distinct from optional focus intervals on calendar items. */
import type { Editor } from "./editor";
import { dateField, isoDay } from "./date-field";
import { command, dialog, save, toolbar } from "./features";
import { element, status } from "./elements";
import { calendarDay, text } from "./labels";
import { today, offset } from "./week-days";
import { isClosed } from "./taskflow-state";
import { watch, permission, type Hours } from "./timebook-reminder";

/** A reminder write redraws this window. Carry only the reviewed date and any unsent edit across it. */
const reports = new WeakMap<Editor, { date: string; total?: string }>();

/** Validate an unambiguous hours-and-minutes value.
 * @param raw - User-entered duration.
 * @returns Whole minutes including zero, or undefined on invalid input.
 */
export function minutes(raw: string): number | undefined {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(raw.trim());
  if (!match) return;
  const value = Number(match[1]) * 60 + Number(match[2]);
  return value <= 1440 ? value : undefined;
}

/** Use a fixed-width minute part even for explicit zero.
 * @param total - Stored minutes.
 * @returns Editable H:MM duration.
 */
function duration(total: number): string {
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

/** Offer one focus session on an eligible occurrence, independent of its focus flag.
 * @param editor - Active workspace.
 * @param occurrenceId - Exact occurrence, including on recurring tasks.
 * @returns The relevant command when available.
 */
export function focusButton(editor: Editor, occurrenceId: string): HTMLButtonElement | undefined {
  const { data } = editor.drafts;
  const book = data.workflows?.timebook;
  if (!book || !data.writable) return;
  const active = book.active === occurrenceId;
  const occurrence = data.occurrences.find((o) => o.id === occurrenceId);
  const task = data.tasks.find((t) => t.id === occurrence?.taskId);
  if (
    !active &&
    (book.active ||
      !task ||
      isClosed(occurrence?.status ?? task.status) ||
      data.topics.find((t) => t.id === task.topicId)?.archived)
  )
    return;
  const title = active ? "hoursStop" : book.recent.includes(occurrenceId) ? "hoursResume" : "hoursStart";
  const button = command(text(title), () =>
    save(editor, "timebook", { kind: active ? "stop" : "start", occurrenceId }),
  );
  button.className = "hours-focus";
  return button;
}

/** Select one opt-in window and ask for system permission only when enabling.
 * @param editor - Current repository.
 * @param book - Committed preferences.
 * @param panel - Daily report modal.
 */
function preferences(editor: Editor, book: Hours, panel: HTMLElement): void {
  const label = document.createElement("label");
  label.textContent = text("hoursMode");
  const choice = document.createElement("select");
  choice.id = "hours-mode";
  choice.add(new Option(text("hoursOff"), "off"));
  choice.add(new Option(text("hoursEvening"), "evening"));
  choice.add(new Option(text("hoursMorning"), "morning"));
  choice.value = book.mode;
  choice.disabled = !editor.drafts.data.writable;
  choice.onchange = async () => {
    const mode = choice.value;
    choice.disabled = true;
    if (mode !== "off") await permission();
    choice.disabled = false;
    if (!panel.isConnected) return;
    const total = element<HTMLInputElement>("hours-total");
    const date = element<HTMLInputElement>("hours-date").value;
    reports.set(editor, { date, total: total.value === total.defaultValue ? undefined : total.value });
    save(editor, "timebook", { kind: "remind", mode }, "daily-hours");
  };
  label.append(choice);
  panel.append(label);
  if (book.elsewhere) panel.append(text("hoursElsewhere"));
  if (book.mode !== "off" && (!("Notification" in window) || Notification.permission !== "granted"))
    panel.append(text("hoursDenied"));
}

/** Bind the reviewed date to exactly one replaceable value.
 * @param editor - Active window.
 * @param panel - Local modal.
 * @param book - Committed daily totals.
 */
function report(editor: Editor, panel: HTMLElement, book: Hours): void {
  const field = document.createElement("input");
  field.id = "hours-date";
  field.setAttribute("aria-label", text("hoursDate"));
  const tools = document.createElement("div");
  tools.className = "date-field";
  tools.append(field);
  const total = document.createElement("input");
  total.id = "hours-total";
  total.placeholder = "7:30";
  total.setAttribute("aria-label", text("hoursInput"));
  const state = document.createElement("output");
  const submit = command(text("hoursReport"), () => {
    const value = minutes(total.value);
    if (value === undefined) {
      status(text("hoursInvalid"), true);
      total.focus();
      return;
    }
    reports.delete(editor);
    save(
      editor,
      "timebook",
      { kind: "report", day: isoDay(field.value), minutes: value },
      "daily-hours",
    );
  });
  /** Display a stored zero as distinct from a missing day. */
  const refresh = () => {
    let day = "";
    try {
      day = isoDay(field.value);
    } catch {
      day = "";
    }
    const saved = book.hours[day];
    total.value = saved === undefined ? "" : duration(saved);
    total.defaultValue = total.value;
    total.disabled = submit.disabled = !day || !editor.drafts.data.writable;
    state.textContent = !day
      ? text("invalid_date")
      : saved === undefined
        ? text("hoursNone")
        : text("hoursSaved", { total: total.value });
    submit.textContent = text(saved === undefined ? "hoursReport" : "hoursCorrect");
  };
  /** Show a local date. @param day - ISO calendar value. */
  const select = (day: string) => {
    field.value = calendarDay(day);
    refresh();
  };
  field.oninput = refresh;
  total.onkeydown = (e) => {
    if (e.key === "Enter") submit.click();
  };
  const shortcuts = document.createElement("div");
  shortcuts.className = "hours-row";
  shortcuts.append(
    command(text("hoursToday"), () => select(today())),
    command(text("hoursYesterday"), () => select(offset(today(), -1))),
    state,
  );
  const row = document.createElement("div");
  row.className = "hours-row";
  row.append(total, submit);
  const label = document.createElement("label");
  label.htmlFor = total.id;
  label.textContent = text("hoursInput");
  const hint = document.createElement("p");
  hint.textContent = text("hoursHint");
  panel.append(tools, shortcuts, label, row, hint);
  dateField(field.id, "hoursDate");
  const pending = reports.get(editor);
  reports.delete(editor);
  field.value = pending?.date ?? calendarDay(today());
  refresh();
  if (pending?.total !== undefined) total.value = pending.total;
  total.focus();
}

/** Open the report on demand and attach focus to existing compact action menus.
 * @param editor - Currently mounted document or calendar.
 */
export function mount(editor: Editor): void {
  const book = editor.drafts.data.workflows?.timebook;
  if (!book) return;
  const button = toolbar(
    "daily-hours",
    text(book.active ? "hoursCurrent" : "hoursTitle"),
    "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2",
    () => {
      const panel = dialog(text("hoursTitle"));
      panel.classList.add("hours");
      if (book.active) panel.append(focusButton(editor, book.active) ?? text("hoursCurrent"));
      report(editor, panel, book);
      preferences(editor, book, panel);
    },
  );
  button.classList.toggle("running", !!book.active);
  if (!editor.drafts.data.writable) return;
  watch(editor, button, book);
  for (const menu of document.querySelectorAll(
    ".week-card-controls > details,.views-card .views-options",
  )) {
    const item = menu.closest<HTMLElement>("[data-occurrence]")!;
    const option = focusButton(editor, item.dataset.occurrence!);
    if (option) menu.append(option);
  }
  if (editor.view === "action") {
    const option = focusButton(editor, element("planned-days").dataset.id!);
    if (option) element("action-view").append(option);
  }
}
