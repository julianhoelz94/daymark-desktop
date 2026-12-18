/** @file Preview upcoming dates before creating a cadence or changing a missed-day preference. */
import type { Occurrence } from "../src/entities/commands";
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { dialog, save } from "./features";
import { text, calendarDay, errorMessage } from "./labels";
import { upcoming, missedDate } from "./taskflow-calendar";
import { field, select } from "./taskflow-fields";
import { series, type Rule, type Series } from "./taskflow-state";
import { button, node } from "./week-controls";
import { today } from "./week-days";

/** Labels in ISO weekday order. */
const days = ["weekMon", "weekTue", "weekWed", "weekThu", "weekFri", "weekSat", "weekSun"] as const;

/**
 * Offer the per-series policy without changing another task or rewriting a plan.
 * @param host - Dialog area.
 * @param current - Saved generation policy if any.
 * @returns Mounted selector.
 */
function missed(host: HTMLElement, current?: Series): HTMLSelectElement {
  const policy = select(host, "flow-missed", "flowMissed", { one: "flowKeep", all: "flowGenerate" });
  policy.value = current?.rule.missed ?? "one";
  return policy;
}

/**
 * Show dates as local calendar days. Include the original anchor only before creation.
 * @param host - Preview area.
 * @param rule - Validated recurrence rule.
 * @param through - Last accounted day.
 */
function preview(host: HTMLElement, rule: Rule, through?: string): void {
  const values = upcoming(rule, through);
  if (!through && !values.length) throw Error("invalid_date");
  host.replaceChildren(
    node("strong", text("flowPreview")),
    node("p", values.map(calendarDay).join(" · ") || text("flowNone")),
  );
  if (rule.frequency === "monthly" || rule.frequency === "yearly")
    host.append(node("small", text("flowMonthHint")));
}

/**
 * Existing rules retain their original anchors and cadence.
 * @param editor - Active workspace.
 * @param current - Saved series.
 */
function policy(editor: Editor, current: Series): void {
  const panel = dialog(text("flowSchedule"));
  panel.append(node("p", text("flowPolicyHelp")));
  const picker = missed(panel, current);
  const output = node("div", "", "flow-preview");
  const after = current.rule.missed === "one" && current.through < today() ? today() : current.through;
  preview(output, current.rule, after);
  const submit = button(
    text("flowPolicy"),
    () => {
      panel.close();
      save(
        editor,
        "taskflow",
        { kind: "policy", taskId: current.taskId, missed: picker.value, today: today() },
        "flow-repeat",
      );
    },
    "flow-policy",
  );
  if (missedDate(current, today()))
    panel.append(
      button(
        text("flowCatchUp"),
        () => {
          panel.close();
          save(
            editor,
            "taskflow",
            { kind: "sync", taskId: current.taskId, today: today() },
            "flow-repeat",
          );
        },
        "flow-catchup",
      ),
    );
  panel.append(output, submit);
  picker.focus();
}

/**
 * Weekly selections are calendar weekdays, never local timestamps.
 * @param host - Active command editor.
 * @returns Mounted weekday group.
 */
function weekdays(host: HTMLElement): HTMLFieldSetElement {
  const box = node("fieldset", "", "flow-days");
  box.append(node("legend", text("flowWeekdays")));
  days.forEach((name, index) => {
    const label = node("label", text(name));
    const input = node("input");
    input.type = "checkbox";
    input.value = String(index + 1);
    label.prepend(input);
    box.append(label);
  });
  host.append(box);
  return box;
}

/**
 * Read a complete rule from the dialog. Invalid dates never reach the host.
 * @param panel - Open dialog.
 * @param occurrence - Existing action to repeat.
 * @returns Reader for current field values.
 */
function fields(panel: HTMLElement, occurrence: Occurrence): () => Rule {
  const group = node("div", "", "flow-pair");
  panel.append(group);
  const frequency = select(group, "flow-frequency", "flowFrequency", {
    daily: "flowDaily",
    weekly: "flowWeekly",
    monthly: "flowMonthly",
    yearly: "flowYearly",
  });
  const interval = field(group, "flow-interval", "flowInterval");
  interval.type = "number";
  interval.min = "1";
  interval.max = "9999";
  interval.value = "1";
  const box = weekdays(panel);
  const start = field(panel, "flow-start", "flowStart", true);
  start.value = calendarDay(occurrence.planned[0] ?? today());
  const stop = field(panel, "flow-stop", "flowStop", true);
  const policy = missed(panel);
  frequency.focus();
  return () => {
    box.hidden = frequency.value !== "weekly";
    const count = interval.valueAsNumber;
    if (!Number.isInteger(count) || count < 1 || count > 9999) throw Error("invalid_request");
    const rule: Rule = {
      frequency: frequency.value,
      interval: count,
      start: isoDay(start.value),
      stop: stop.value ? isoDay(stop.value) : null,
      missed: policy.value === "all" ? "all" : "one",
      weekdays: box.hidden
        ? []
        : Array.from(box.querySelectorAll<HTMLInputElement>("input:checked"), (day) =>
            Number(day.value),
          ),
    };
    if (rule.stop && rule.stop < rule.start) throw Error("invalid_date");
    return rule;
  };
}

/**
 * Separate valid date previews from the checked creation request.
 * @param editor - Active workspace.
 * @param occurrence - Exact selected instance.
 */
export function repeat(editor: Editor, occurrence: Occurrence): void {
  const current = series(editor.drafts.data, occurrence.taskId);
  if (current) return policy(editor, current);
  const panel = dialog(text("flowRepeat"));
  panel.classList.add("flow-editor");
  const read = fields(panel, occurrence);
  const output = node("div", "", "flow-preview");
  output.setAttribute("aria-live", "polite");
  const submit = button(
    text("flowRepeat"),
    () => {
      const rule = refresh();
      if (!rule) return;
      panel.close();
      save(
        editor,
        "taskflow",
        { kind: "start", occurrenceId: occurrence.id, rule, today: today() },
        "flow-repeat",
      );
    },
    "flow-start-repeat",
  );
  /** Refresh the preview without storing a partial series. @returns A validated rule when available. */
  function refresh(): Rule | undefined {
    try {
      const rule = read();
      preview(output, rule);
      submit.disabled = false;
      return rule;
    } catch (error) {
      output.textContent = errorMessage(error);
      submit.disabled = true;
      return;
    }
  }
  panel.append(output, submit);
  panel.oninput = refresh;
  refresh();
}
