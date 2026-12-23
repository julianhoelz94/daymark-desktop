/** @file Shared commands for task detail, week and board cards. */
import type { Occurrence, TaskStatus } from "../src/entities/commands";
import type { Editor } from "./editor";
import { dialog, save as change } from "./features";
import { calendarDay, text, type Label } from "./labels";
import { mentionText } from "./mention-data";
import { icon } from "./symbol";
import { related } from "./taskflow-related";
import { review } from "./taskflow-scope";
import { repeat } from "./taskflow-series";
import { descendants, isClosed, series, type Task } from "./taskflow-state";
import { button, node, save, statuses } from "./week-controls";

/**
 * Route status changes through a single occurrence-aware entry point.
 * @param editor - Active workspace.
 * @param occurrence - Exact instance.
 * @param status - Requested status.
 * @param id - Optional focus target after saving.
 */
export function setStatus(
  editor: Editor,
  occurrence: Occurrence,
  status: TaskStatus,
  id?: string,
): void {
  if (editor.drafts.data.workflows?.taskflow) return review(editor, occurrence, status, id);
  save(editor, occurrence, "status", status, id);
}

/**
 * Open work by stable identity, optionally preserving a historical occurrence.
 * @param editor - Active workspace.
 * @param task - Task or series identity.
 * @param occurrence - Optional exact instance ID.
 */
function open(editor: Editor, task: string, occurrence?: string): void {
  editor.calendar.occurrence = occurrence;
  editor.openRecord("action", task);
}

/**
 * Show both ends of a follow-up separately from true structural children.
 * @param editor - Active workspace.
 * @param host - Destination.
 * @param id - Current task ID.
 */
function relations(editor: Editor, host: HTMLElement, id: string): void {
  const data = editor.drafts.data;
  const edges = data.workflows!.taskflow!.edges;
  const edge = edges.find((item) => item.taskId === id);
  /** Add a link only when the related task is live.
   * @param title - Localized relation name.
   * @param target - Related record.
   */
  function link(title: Label, target?: string | null): void {
    const task = data.tasks.find((item) => item.id === target);
    if (!task) return;
    const jump = button(text(title, { title: mentionText(data, task.title) }), () =>
      open(editor, task.id),
    );
    jump.className = "link";
    host.append(jump);
  }
  link("flowParent", edge?.parentId);
  link("flowFollows", edge?.followsId);
  for (const item of edges) if (item.followsId === id) link("flowFollowedBy", item.taskId);
}

/**
 * Display every generated instance on the detail page, with the original day and current status.
 * @param editor - Active workspace.
 * @param host - Detail area.
 * @param occurrence - Selected occurrence.
 */
function history(editor: Editor, host: HTMLElement, occurrence: Occurrence): void {
  const data = editor.drafts.data;
  const current = series(data, occurrence.taskId);
  if (!current) return;
  const label = node("label", text(current.ended ? "flowEnded" : "flowHistory"));
  const select = node("select");
  select.id = "flow-history";
  for (const row of data.occurrences.filter((row) => row.taskId === occurrence.taskId)) {
    select.add(new Option(calendarDay(row.originalKey!) + " · " + text(statuses[row.status!]), row.id));
  }
  select.value = occurrence.id;
  select.onchange = () => open(editor, occurrence.taskId, select.value);
  label.append(select);
  host.append(label);
}

/**
 * Summarize progress across the whole subtree, independent of hidden state.
 * @param children - All descendants including closed work.
 * @returns Localized completed/total ratio.
 */
function progress(children: Task[]): string {
  return text("flowProgress", {
    done: children.filter((child) => isClosed(child.status)).length,
    total: children.length,
  });
}

/**
 * Keep links available even when the parent is collapsed or read-only.
 * @param editor - Active workspace.
 * @param host - Action area.
 * @param task - Exact task.
 */
function subtree(editor: Editor, host: HTMLElement, task: Task): void {
  const data = editor.drafts.data;
  const children = descendants(data, task.id, true);
  if (!children.length) return;
  const group = node("details");
  group.append(node("summary", progress(children)));
  for (const child of children) {
    const link = button(child.title + " · " + text(statuses[child.status]), () =>
      open(editor, child.id),
    );
    link.className = "link";
    group.append(link);
  }
  host.append(group);
  if (!data.writable || isClosed(task.status)) return;
  const hidden = !!data.workflows!.taskflow!.edges.find((e) => e.taskId === task.id)?.hidden;
  host.append(
    button(
      text(hidden ? "flowShow" : "flowHide"),
      () => change(editor, "taskflow", { kind: "visibility", taskId: task.id, hidden: !hidden }),
      "flow-collapse",
    ),
  );
}

/**
 * Render one shared toolbox in either the task detail area or a transient card menu.
 * @param editor - Active workspace.
 * @param host - Detail or contextual command area.
 * @param occurrence - Exact saved instance.
 * @param panel - Context menu to dismiss before invoking another dialog.
 */
export function commands(
  editor: Editor,
  host: HTMLElement,
  occurrence: Occurrence,
  panel?: HTMLDialogElement,
): void {
  const data = editor.drafts.data;
  if (!data.workflows?.taskflow) return;
  const task = data.tasks.find((t) => t.id === occurrence.taskId)!;
  const toolbar = node("div", "", "flow-actions");
  host.append(toolbar);
  relations(editor, toolbar, task.id);
  if (!panel) history(editor, toolbar, occurrence);
  subtree(editor, toolbar, task);
  if (!data.writable) return;
  /** Add a command and dismiss any existing context dialog before running it.
   * @param name - Localized action.
   * @param id - Stable control ID.
   * @param run - Review or navigate.
   */
  function add(name: Label, id: string, run: () => void): void {
    toolbar.append(
      button(
        text(name),
        () => {
          panel?.close();
          run();
        },
        panel ? "menu-" + id : id,
      ),
    );
  }
  add("flowChild", "flow-child", () => related(editor, occurrence, "child"));
  add("flowFollow", "flow-follow", () => related(editor, occurrence, "follow"));
  const current = series(data, task.id);
  if (!current?.ended && (current || !isClosed(occurrence.status ?? task.status)))
    add(current ? "flowSchedule" : "flowRepeat", "flow-repeat", () => repeat(editor, occurrence));
  if (panel) {
    add("weekOpenActions", "flow-open", () => open(editor, task.id, occurrence.id));
    add("weekDelete", "flow-delete", () => review(editor, occurrence, "delete"));
  }
}

/**
 * Keep Week information near its source, including for keyboard and edge-of-window requests.
 * @param panel - Open native dialog, with its content already measured by the layout engine.
 * @param host - Source card for keyboard access.
 * @param pointer - Optional location of the contextual click.
 */
function placeMenu(panel: HTMLDialogElement, host: HTMLElement, pointer?: MouseEvent): void {
  panel.classList.add("week-context");
  const card = host.getBoundingClientRect();
  const x = pointer?.clientX ?? card.left + card.width / 2;
  const y = pointer?.clientY ?? card.top + 10;
  panel.style.left = Math.max(8, Math.min(x, window.innerWidth - panel.offsetWidth - 8)) + "px";
  panel.style.top = Math.max(8, Math.min(y, window.innerHeight - panel.offsetHeight - 8)) + "px";
  panel.onclick = (event) => {
    if (event.target !== panel) return;
    const { left, right, top, bottom } = panel.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom)
      panel.close();
  };
}

/**
 * Bind contextual actions to one card including the context-menu key and Shift+F10.
 * @param editor - Active workspace.
 * @param host - Card element.
 * @param occurrence - Exact instance.
 * @param describe - Optional information shown above the commands on a weekly card.
 */
export function bindTaskMenu(
  editor: Editor,
  host: HTMLElement,
  occurrence: Occurrence,
  describe?: (panel: HTMLDialogElement) => void,
): void {
  const data = editor.drafts.data;
  if ((!data.workflows?.taskflow && !describe) || !data.writable) return;
  const task = data.tasks.find((item) => item.id === occurrence.taskId)!;
  const label = mentionText(data, task.title);
  const title = text("flowMenu", { title: label });
  /** Open a keyboard-accessible command panel for this one instance.
   * @param pointer - Optional context-click position.
   */
  function show(pointer?: MouseEvent): void {
    const panel = dialog(describe ? label : title);
    describe?.(panel);
    commands(editor, panel, occurrence, panel);
    if (describe) placeMenu(panel, host, pointer);
    panel.querySelector<HTMLButtonElement>("#menu-flow-child")?.focus();
  }
  if (describe) {
    const action = button(text("weekInfo"), () => show());
    action.className = "flow-command link";
    const menu = host.querySelector(".week-card-controls > details")!;
    if (data.workflows?.planner) menu.querySelector("summary")!.after(action);
    else menu.append(action);
  } else {
    const action = button(title, show);
    action.className = "flow-command";
    icon(action, "M4 4h6v6H4zM7 10v7h6m0-3h7v6h-7z");
    const controls = host.querySelector(".week-card-controls") ?? host;
    controls.append(action);
  }
  host.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    show(event);
  });
  host.addEventListener("keydown", (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      show();
    }
  });
  if (!data.workflows?.taskflow) return;
  const children = descendants(data, task.id, true);
  const parent = data.workflows.taskflow.edges.find((item) => item.taskId === task.id)?.parentId;
  if (parent || children.length) {
    const title = data.tasks.find((item) => item.id === parent)?.title;
    const summary = node(
      "small",
      [title && text("flowParent", { title }), children.length ? progress(children) : ""]
        .filter(Boolean)
        .join(" · "),
      "flow-caption",
    );
    host.append(summary);
  }
}
