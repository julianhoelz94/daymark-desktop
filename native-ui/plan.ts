/** @file Move a saved plan to next Monday by drag or button, with one revision-checked undo. */
import type { Occurrence } from "../src/entities/commands";
import { isoDay } from "./date-field";
import { shortcut } from "./week-controls";
import { element, run } from "./elements";
import { calendarDay, text } from "./labels";

/** A reversible change is valid for just one occurrence and committed revision. */
interface Reversal {
  merged: boolean;
  id: string;
  revision: number;
  from: string;
  to: string;
}

/**
 * Calculate next week's Monday using calendar days and no local time offset.
 * @param day - Validated ISO day.
 * @returns The next Monday or an empty string at the upper calendar limit.
 */
function monday(day: string): string {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + 8 - (date.getUTCDay() || 7));
  return date.getUTCFullYear() > 9999 ? "" : date.toISOString().slice(0, 10);
}

/**
 * Submit through the same validated form used for manual movement.
 * @param day - Already validated target day.
 */
function submit(day: string): void {
  const field = element<HTMLInputElement>("move-to");
  field.value = calendarDay(day);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  element<HTMLFormElement>("move-form").requestSubmit();
}

/**
 * Accept only a drag started by this particular control. Never consume a file or pasted text.
 * @param chip - Draggable representation of one selected date.
 * @param target - Keyboard-accessible destination.
 */
function bindDrop(chip: HTMLElement, target: HTMLButtonElement): void {
  let dragging = false;
  /** Remove a highlight when cancelled or after the operation finishes. */
  const reset = () => {
    dragging = false;
    target.classList.remove("drop-active");
  };
  chip.ondragstart = (event) => {
    dragging = true;
    event.dataTransfer?.setData("text/plain", "daymark-plan");
  };
  chip.ondragend = reset;
  target.ondragover = (event) => {
    if (!dragging) return;
    event.preventDefault();
    target.classList.add("drop-active");
  };
  target.ondragleave = () => target.classList.remove("drop-active");
  target.ondrop = (event) => {
    event.preventDefault();
    if (!dragging) return;
    reset();
    target.click();
  };
}

/** One window's most recent reversible plan change. */
export class Plan {
  private reverse?: Reversal;

  /**
   * Remember whether the destination already had its own assignment.
   * @param previous - Original set of planned days.
   * @param revision - Result revision from the committed receipt.
   */
  remember(previous: Occurrence, revision: number): void {
    const from = element<HTMLSelectElement>("move-from").value;
    const to = isoDay(element<HTMLInputElement>("move-to").value);
    this.reverse =
      from === to
        ? undefined
        : { id: previous.id, revision, from: to, to: from, merged: previous.planned.includes(to) };
  }

  /**
   * Bind the shortcuts on an editable, scheduled occurrence only.
   * @param occurrence - Visible occurrence.
   * @param revision - Currently displayed repository revision.
   * @param restore - Re-add the original day after a move onto an existing plan.
   */
  mount(occurrence: Occurrence, revision: number, restore?: (day: string) => Promise<void>): void {
    const select = element<HTMLSelectElement>("move-from");
    // Another window may have moved the draft's source. Never substitute a different day.
    if (!select.value) {
      const prompt = new Option(text("choosePlan"), "", true, true);
      prompt.disabled = true;
      select.add(prompt, 0);
    }
    const chip = element("plan-chip");
    const target = element<HTMLButtonElement>("next-monday");
    element("plan-controls").hidden = false;
    /** Keep the drop target in sync with the selected assignment. */
    const update = () => {
      const next = select.value && monday(select.value);
      chip.hidden = target.hidden = !next;
      chip.textContent = text("planDrag", { day: calendarDay(select.value) });
      target.textContent = text("planMonday", { day: calendarDay(next) });
      target.onclick = () => submit(next);
    };
    select.onchange = update;
    update();
    bindDrop(chip, target);
    const undo = this.reverse;
    if (undo?.id === occurrence.id && undo.revision === revision && (!undo.merged || restore))
      this.bindUndo(undo, select, restore);
  }

  /**
   * Leave native text editing shortcuts intact and scope undo to the active task.
   * @param change - Checked inverse of the prior move.
   * @param select - Editable assignment selector.
   * @param restore - Optional callback when a destination was already planned.
   */
  private bindUndo(
    change: Reversal,
    select: HTMLSelectElement,
    restore?: (day: string) => Promise<void>,
  ): void {
    const button = element<HTMLButtonElement>("undo-move");
    button.hidden = false;
    button.onclick = () => {
      if (change.merged) return run(() => restore!(change.to));
      select.value = change.from;
      this.reverse = undefined;
      submit(change.to);
    };
    shortcut(element("action-view"), button);
  }
}
