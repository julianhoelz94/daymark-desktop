/** @file Create an independently scheduled task with an explicit edge to a saved task. */
import type { Occurrence } from "../src/entities/commands";
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { dialog, save } from "./features";
import { calendarDay, errorMessage, text } from "./labels";
import { field, select } from "./taskflow-fields";
import { node, priorities } from "./week-controls";

/**
 * Require a new title and an explicit choice of assignment and priority.
 * @param editor - Active workspace.
 * @param occurrence - Source task and initial matching day for children.
 * @param relation - Structural child or independent follow-up.
 */
export function related(editor: Editor, occurrence: Occurrence, relation: "child" | "follow"): void {
  const label = text(relation === "child" ? "flowChild" : "flowFollow");
  const panel = dialog(label);
  panel.classList.add("flow-editor");
  const form = node("form");
  panel.append(form);
  const title = field(form, "flow-title", "task");
  title.required = true;
  const days = field(form, "flow-plans", "flowPlans");
  days.placeholder = text("dateHint");
  if (relation === "child") days.value = occurrence.planned.map(calendarDay).join(", ");
  const deadline = field(form, "flow-due", "deadline", true);
  const priority = select(
    form,
    "flow-priority",
    "weekPriority",
    Object.fromEntries(priorities.entries()),
  );
  const submit = node("button", label);
  submit.id = "flow-create";
  submit.type = "submit";
  form.append(submit);
  form.onsubmit = (event) => {
    event.preventDefault();
    try {
      if (!title.value.trim()) throw Error("invalid_request");
      const planned = days.value.trim() ? days.value.split(",").map((date) => isoDay(date.trim())) : [];
      const action = {
        title: title.value.trim(),
        planned,
        due: deadline.value ? isoDay(deadline.value) : null,
      };
      panel.close();
      save(editor, "taskflow", {
        kind: "related",
        taskId: occurrence.taskId,
        relation,
        priority: Number(priority.value),
        action,
      });
    } catch (error) {
      panel.querySelector(".dialog-error")!.textContent = errorMessage(error);
    }
  };
  title.focus();
}
