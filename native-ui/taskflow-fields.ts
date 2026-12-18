/** @file Accessible date and selection fields for task dialogs. */
import { dateField } from "./date-field";
import { text, type Label } from "./labels";
import { node } from "./week-controls";

/**
 * Append one select with a visible and programmatic label.
 * @param host - Active command editor.
 * @param id - Stable field ID.
 * @param title - Localized field name.
 * @param choices - Stable values paired with labels.
 * @returns Mounted control.
 */
export function select(
  host: HTMLElement,
  id: string,
  title: Label,
  choices: Record<string, Label>,
): HTMLSelectElement {
  const label = node("label", text(title));
  const field = node("select");
  field.id = id;
  for (const [key, name] of Object.entries(choices)) field.add(new Option(text(name), key));
  label.append(field);
  host.append(label);
  return field;
}

/**
 * Use the same typed German calendar control as the main document.
 * @param host - Active command editor.
 * @param id - Stable field ID.
 * @param title - Localized field name.
 * @param calendar - Include a native day picker beside the input.
 * @returns Mounted control.
 */
export function field(host: HTMLElement, id: string, title: Label, calendar = false): HTMLInputElement {
  const label = node("label", text(title));
  const input = node("input");
  input.id = id;
  input.autocomplete = "off";
  label.htmlFor = id;
  const entry = node("div", "", calendar ? "date-entry" : "");
  entry.append(input);
  const wrapper = node("div", "", "date-field");
  wrapper.append(label, entry);
  host.append(wrapper);
  if (calendar) dateField(id, title);
  return input;
}
