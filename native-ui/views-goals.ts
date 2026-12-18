/** @file Create goals and manage explicit task links without moving any work. */
import type { Editor } from "./editor";
import { save } from "./features";
import { text } from "./labels";
import { button, node } from "./week-controls";
import { rows, type Goal } from "./views-data";

/** A numbered label distinguishes two like-named tasks in the same topic. */
interface Choice {
  id: string;
  name: string;
}

/**
 * Offer one entry per live task, even when it recurs on many dates.
 * @param editor - Current saved records.
 * @returns Task choices with topic and position to disambiguate duplicate titles.
 */
function choices(editor: Editor): Choice[] {
  const result = new Map<string, Choice>();
  for (const { topic, task } of rows(editor.drafts.data)) {
    if (result.has(task.id)) continue;
    result.set(task.id, {
      id: task.id,
      name: text("viewsContribution", {
        title: task.title,
        topic: topic.title,
        number: result.size + 1,
      }),
    });
  }
  return [...result.values()];
}

/**
 * Preserve an uncommitted goal title across topic switches and stale revisions.
 * @param editor - Writable editor.
 * @param host - Goal management panel.
 */
function create(editor: Editor, host: HTMLElement): void {
  const form = node("form", "", "views-tools");
  form.id = "views-create";
  const title = node("input");
  title.required = true;
  title.maxLength = 160;
  title.id = "views-title";
  const label = node("label", text("viewsGoalLabel"));
  label.htmlFor = title.id;
  const commit = node("button", text("viewsAddGoal"));
  commit.type = "submit";
  form.append(label, title, commit);
  host.append(form);
  editor.drafts.bind(
    form.id,
    "",
    (v) => ({ kind: "workflow", feature: "views", edit: { kind: "create", title: v[title.id] } }),
    () => {},
    () => editor.paint("views-title"),
  );
}

/**
 * Offer only unlinked tasks and send only the exact membership change.
 * @param editor - Current session.
 * @param panel - Selected goal.
 * @param goal - Saved goal.
 * @param available - Candidates outside the current set.
 */
function link(editor: Editor, panel: HTMLElement, goal: Goal, available: Choice[]): void {
  if (!available.length) {
    panel.append(node("p", text("viewsAllLinked"), "views-hint"));
    return;
  }
  const bar = node("div", "", "views-tools");
  const select = node("select");
  select.setAttribute("aria-label", text("viewsChooseTask", { title: goal.title }));
  select.add(new Option(text("viewsChoose"), ""));
  for (const row of available) select.add(new Option(row.name, row.id));
  const add = button(text("viewsLink"), () =>
    save(editor, "views", { kind: "link", goalId: goal.id, taskId: select.value, linked: true }),
  );
  add.disabled = true;
  select.onchange = () => {
    add.disabled = !select.value;
  };
  bar.append(select, add);
  panel.append(bar);
}

/**
 * Supply a separate confirmation so removing a membership cannot remove a whole goal.
 * @param editor - Active workspace.
 * @param goal - Goal identity.
 * @returns Confirmation disclosure.
 */
function removal(editor: Editor, goal: Goal): HTMLElement {
  const confirm = node("details");
  confirm.append(
    node("summary", text("viewsRemove")),
    node("p", text("viewsRemoveHint"), "views-hint"),
    button(text("viewsRemove"), () => save(editor, "views", { kind: "remove", goalId: goal.id })),
  );
  return confirm;
}

/**
 * List current contributors and let the user follow or unlink individual tasks.
 * @param editor - Repository owner.
 * @param host - Current page.
 * @param goals - Goal records in creation order.
 */
export function manage(editor: Editor, host: HTMLElement, goals: Goal[]): void {
  const writable = editor.drafts.data.writable;
  host.append(node("p", text("viewsGoalScope"), "views-hint"));
  if (writable) create(editor, host);
  if (!goals.length) host.append(node("p", text("viewsNoGoals"), "views-hint"));
  const all = choices(editor);
  for (const goal of goals) {
    const members = new Set(goal.tasks);
    const area = node("section", "", "views-goal");
    area.dataset.goal = goal.id;
    area.append(node("h3", goal.title));
    for (const { id, name } of all.filter((row) => members.has(row.id))) {
      const entry = node("div", "", "views-tools");
      entry.append(button(name, () => editor.openRecord("action", id)));
      if (writable) {
        const unlink = button("×", () =>
          save(editor, "views", { kind: "link", goalId: goal.id, taskId: id, linked: false }),
        );
        unlink.title = text("viewsUnlink", { title: name });
        unlink.setAttribute("aria-label", unlink.title);
        entry.append(unlink);
      }
      area.append(entry);
    }
    if (writable) {
      link(
        editor,
        area,
        goal,
        all.filter((row) => !members.has(row.id)),
      );
      area.append(removal(editor, goal));
    }
    host.append(area);
  }
}
