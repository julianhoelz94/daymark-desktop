/** @file Separate explicit occurrence and descendant decisions from the atomic write. */
import type { Occurrence, TaskStatus } from "../src/entities/commands";
import type { Editor } from "./editor";
import { dialog, save } from "./features";
import { text, calendarDay, type Label } from "./labels";
import { upcoming } from "./taskflow-calendar";
import { descendants, isClosed, series, type Task } from "./taskflow-state";
import { button, node, statuses } from "./week-controls";
import { today } from "./week-days";

/** Encoded choices reviewed by the user. */
interface Review {
  kind: "transition";
  occurrenceId: string;
  target: TaskStatus | "delete";
  today: string;
  reviewed: string[];
  children?: "all" | "parent" | "promote";
  scope?: "one" | "series";
  endSeries?: string[];
}

/** One labelled choice. */
type Option = [Label, () => void];

/**
 * Dismissal, Escape and Cancel never invoke the commit callback.
 * @param title - Review title.
 * @param description - Scope statement.
 * @param tasks - Exact affected records.
 * @param options - Available affirmative choices.
 */
function ask(title: string, description: string, tasks: Task[], options: Option[]): void {
  const panel = dialog(title);
  panel.classList.add("flow-scope");
  panel.append(node("p", description));
  const list = node("ul");
  for (const task of tasks) list.append(node("li", task.title + " · " + text(statuses[task.status])));
  if (tasks.length) panel.append(list);
  const controls = node("div", "", "flow-actions");
  const cancel = button(text("cancel"), () => panel.close());
  for (const [name, choose] of options) {
    const control = button(
      text(name),
      () => {
        panel.close();
        choose();
      },
      "flow-" + name,
    );
    if (name === "weekConfirm") control.id = "week-delete-confirm";
    controls.append(control);
  }
  controls.append(cancel);
  panel.append(controls);
  cancel.focus();
}

/**
 * Cascade only after reviewing all repeating subtrees separately.
 * @param editor - Active workspace.
 * @param edit - Review under construction.
 * @param children - Exact descendant tasks.
 * @param submit - Commit the reviewed choice.
 */
function deleteAll(editor: Editor, edit: Review, children: Task[], submit: () => void): void {
  const repeating = children.filter((task) => series(editor.drafts.data, task.id));
  edit.children = "all";
  if (!repeating.length) return submit();
  ask(text("flowEndChildren"), text("flowRetain"), repeating, [
    [
      "flowEndConfirm",
      () => {
        edit.endSeries = repeating.map((task) => task.id);
        submit();
      },
    ],
  ]);
}

/**
 * Handle the parent decision independently of any series choice.
 * @param editor - Active workspace.
 * @param edit - Review under construction.
 * @param title - Parent label.
 * @param children - Exact descendants.
 * @param submit - Commit the reviewed choice.
 */
function parentChoice(
  editor: Editor,
  edit: Review,
  title: string,
  children: Task[],
  submit: () => void,
): void {
  if (!children.length) {
    if (edit.target === "delete" && !edit.scope)
      return ask(title, text("weekDeleteWarning"), [], [["weekConfirm", submit]]);
    return submit();
  }
  if (edit.target === "delete")
    return ask(title, text("flowDeleteChildren"), children, [
      ["flowDeleteAll", () => deleteAll(editor, edit, children, submit)],
      [
        "flowPromote",
        () => {
          edit.children = "promote";
          submit();
        },
      ],
    ]);
  const retire = edit.target === "not_relevant";
  ask(title, text("flowOpenChildren"), children, [
    [
      retire ? "flowRetireAll" : "flowCompleteAll",
      () => {
        edit.children = "all";
        submit();
      },
    ],
    [
      retire ? "flowRetireOnly" : "flowCompleteOnly",
      () => {
        edit.children = "parent";
        submit();
      },
    ],
  ]);
}

/**
 * Predict whether the shared parent identity survives a recurring deletion. The host checks
 * the actual remaining records after generating any successor in the same transaction.
 * @param editor - Reviewed snapshot.
 * @param occurrence - Instance selected for deletion.
 * @param edit - Scope and date already chosen for this command.
 * @returns Whether child links must stay intact.
 */
function retained(editor: Editor, occurrence: Occurrence, edit: Review): boolean {
  const data = editor.drafts.data;
  const slots = data.occurrences.filter((row) => row.taskId === occurrence.taskId);
  if (edit.scope === "series") return slots.some((row) => isClosed(row.status ?? "todo"));
  if (slots.some((row) => row.id !== occurrence.id)) return true;
  const current = series(data, occurrence.taskId)!;
  if (current.ended) return false;
  const { rule, through } = current;
  const cursor = rule.missed === "one" && through < edit.today ? edit.today : through;
  return upcoming(rule, cursor).length > 0;
}

/**
 * Bind both decisions to the original task and occurrence.
 * @param editor - Active workspace.
 * @param occurrence - Exact selected occurrence.
 * @param target - Requested transition.
 * @param focus - Focus after commit.
 */
export function review(
  editor: Editor,
  occurrence: Occurrence,
  target: Review["target"],
  focus?: string,
): void {
  const data = editor.drafts.data;
  const task = data.tasks.find((row) => row.id === occurrence.taskId)!;
  const children =
    target === "delete" || isClosed(target) ? descendants(data, task.id, target === "delete") : [];
  const edit: Review = {
    kind: "transition",
    occurrenceId: occurrence.id,
    target,
    today: today(),
    reviewed: children.map((child) => child.id),
  };
  /** Commit the complete review in a single transaction. */
  const submit = () => save(editor, "taskflow", edit, focus);
  /** Skip parent-level decisions when only occurrences are being removed. */
  const proceed = () => {
    if (edit.target === "delete" && edit.scope && retained(editor, occurrence, edit)) {
      edit.reviewed = [];
      return submit();
    }
    parentChoice(editor, edit, task.title, children, submit);
  };
  if (series(data, task.id) && (target === "delete" || target === "not_relevant")) {
    const title = text("flowScope", { title: task.title, day: calendarDay(occurrence.originalKey!) });
    return ask(
      title,
      text("flowRetain"),
      [],
      [
        [
          "flowOne",
          () => {
            edit.scope = "one";
            proceed();
          },
        ],
        [
          "flowEnd",
          () => {
            edit.scope = "series";
            proceed();
          },
        ],
      ],
    );
  }
  proceed();
}
