/** @file Shared, text-only controls and field edits for a single task or occurrence. */
import type { Occurrence } from "../src/entities/commands";
import type { Editor } from "./editor";
import { dateField } from "./date-field";
import { element, run, status } from "./elements";
import { calendarDay, text, type Label } from "./labels";

/** Show a compact secondary date without dropping a year boundary.
 * @param day - ISO date of the other plan or deadline.
 * @param anchor - ISO date of the column.
 * @returns Local month and day, or the full date for another year.
 */
export function shortDate(day: string, anchor: string): string {
  if (day.slice(0, 4) !== anchor.slice(0, 4)) return calendarDay(day);
  return new Intl.DateTimeFormat(document.documentElement.lang || "en", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(Date.parse(day));
}

/** One field per command, so setting a deadline never replaces a plan draft. */
type Field =
  "plan" | "unplan" | "deadline" | "status" | "priority" | "focus" | "delete" | "attach" | "detach";

/**
 * Make a plain element, installing repository text without HTML interpretation.
 * @param tag - Element name.
 * @param caption - Literal text content.
 * @param style - Local class name.
 * @returns Detached node.
 */
export function node<T extends keyof HTMLElementTagNameMap>(
  tag: T,
  caption = "",
  style = "",
): HTMLElementTagNameMap[T] {
  const result = document.createElement(tag);
  result.className = style;
  result.textContent = caption;
  return result;
}

/**
 * Create a named, keyboard-operable action.
 * @param caption - Button text.
 * @param action - Synchronous action or serialized host call.
 * @param id - Stable control or focus ID.
 * @returns Detached button.
 */
export function button(caption: string, action: () => void, id = ""): HTMLButtonElement {
  const control = node("button", caption);
  control.type = "button";
  control.onclick = action;
  if (id) control.id = id;
  return control;
}

/**
 * Inline German date entry with the keyboard-accessible native calendar.
 * @param host - Parent for the form.
 * @param id - Stable input identifier.
 * @param name - Translatable field name.
 * @param submit - Translatable submit button.
 * @param value - Initial display date.
 * @returns Visible form ready for binding.
 */
export function dateForm(
  host: HTMLElement,
  id: string,
  name: Label,
  submit: Label,
  value = "",
): HTMLFormElement {
  const form = node("form", "", "week-date");
  form.id = id + "-form";
  const wrap = node("div", "", "date-field");
  const label = node("label", text(name));
  label.htmlFor = id;
  const entry = node("div", "", "date-entry");
  const input = node("input");
  input.id = id;
  input.autocomplete = "off";
  input.value = value;
  input.required = name !== "deadline";
  const save = node("button", text(submit));
  save.id = id + "-save";
  save.type = "submit";
  entry.append(input);
  wrap.append(label, entry);
  form.append(wrap, save);
  host.append(form);
  dateField(id, name);
  return form;
}

/**
 * Target one occurrence in the repository bound by the current window.
 * @param occurrence - Selected occurrence.
 * @param field - Validated field name.
 * @param value - One requested value.
 * @returns Write intent without a retry identity.
 */
export function change(occurrence: Occurrence, field: Field, value: unknown) {
  return {
    kind: "week",
    edit: { taskId: occurrence.taskId, occurrenceId: occurrence.id, field, value },
  };
}

/**
 * Never let a direct action operate on a newer revision the user has not yet seen.
 * @param editor - Current view.
 * @param intent - Single-field intent or move.
 * @returns Latest acknowledged snapshot.
 * @throws The original host error after an explicit refresh on a stale revision.
 */
export async function commit(editor: Editor, intent: Parameters<Editor["drafts"]["commit"]>[0]) {
  try {
    return await editor.drafts.commit(intent);
  } catch (error) {
    if (error instanceof Error && error.message === "stale_revision") await editor.drafts.refresh();
    editor.paint();
    throw error;
  }
}

/**
 * Serialize immediate actions. Form submissions instead retain input via Drafts.bind.
 * @param editor - Current view.
 * @param occurrence - Exact selected instance.
 * @param field - Field to change.
 * @param value - New value.
 * @param focus - Focus destination once the write succeeds.
 */
export function save(
  editor: Editor,
  occurrence: Occurrence,
  field: Field,
  value: unknown,
  focus?: string,
): void {
  void run(async () => {
    await commit(editor, change(occurrence, field, value));
    if (field === "delete") editor.chooseTopic(editor.topic);
    else editor.paint(focus);
    status(text("saved"));
  });
}

/**
 * Allow one revision-checked reversal without taking over text editing shortcuts.
 * @param host - Scope for the keyboard handler.
 * @param undo - Button available to pointer and keyboard users.
 */
export function shortcut(host: HTMLElement, undo: HTMLButtonElement): void {
  host.onkeydown = (event) => {
    if ((event.target as Element).closest("input,textarea,select") || event.shiftKey || event.altKey)
      return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      undo.click();
    }
  };
}

/** Stable status values shared with the occurrence schema. */
export const statuses = {
  todo: "weekToDo",
  in_progress: "weekDoing",
  completed: "weekDone",
  waiting: "weekWait",
  not_relevant: "weekClosed",
} as const;
/** Priority 0 denotes an unset preference. */
export const priorities = ["weekNormal", "weekLow", "weekMedium", "weekHigh"] as const;

/**
 * Current text in the input of a date form, with no format conversion.
 * @param id - Bound input ID.
 * @returns Raw field text.
 */
export function inputValue(id: string): string {
  return element<HTMLInputElement>(id).value;
}
