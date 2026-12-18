/** @file Keep German date entry independent from a system calendar's language settings. */
import { calendarDay as validateDay } from "../src/services/planning";
import { element } from "./elements";
import { calendarDay, text } from "./labels";

/**
 * Convert typed German dates and pasted ISO calendar days into the command format.
 * @param input - Text in a date field.
 * @returns ISO day without a time zone.
 * @throws If the input is malformed, impossible or outside the supported years.
 */
export function isoDay(input: string): string {
  const iso = input.includes(".") ? input.split(".").reverse().join("-") : input;
  try {
    if (iso.startsWith("0000")) throw RangeError();
    return validateDay(iso);
  } catch {
    throw Error("invalid_date");
  }
}

/**
 * Bind a native calendar button beside a keyboard-editable German date. Only the text field
 * participates in draft recovery. Engines without showPicker expose the ordinary date control.
 * @param id - Stable form field identifier.
 * @param name - Localized field name for the accessible calendar launcher.
 */
export function dateField(id: string, name: "plan" | "deadline" | "moveTo"): void {
  const field = element<HTMLInputElement>(id);
  const container = field.parentElement!;
  const tools = element<HTMLTemplateElement>("day-selector").content.cloneNode(true);
  container.append(tools);
  field.placeholder = text("dateHint");
  const button = container.querySelector("button")!;
  const choice = container.querySelector<HTMLInputElement>(".native-day")!;
  const prompt = text("chooseDay", { field: text(name) });
  button.setAttribute("aria-label", prompt);
  choice.setAttribute("aria-label", prompt);
  button.onclick = () => {
    choice.value = field.value.split(".").reverse().join("-");
    try {
      choice.showPicker();
    } catch {
      button.hidden = true;
      choice.classList.remove("native-day");
      choice.removeAttribute("aria-hidden");
      choice.tabIndex = 0;
      choice.focus();
    }
  };
  choice.onchange = () => {
    field.value = calendarDay(choice.value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  };
}
