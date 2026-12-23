/** @file Week visibility and bounded, date-aware catch-up for recurring work. */
import type { Editor } from "./editor";
import { busy } from "./elements";
import { save } from "./features";
import { text } from "./labels";
import { missedDate } from "./taskflow-calendar";
import { node } from "./week-controls";
import { today } from "./week-days";

/** One active document owns the local midnight check in this webview. */
let timer: number | undefined;
/** Avoid immediately replaying an undone batch or re-rendering an entire long backlog. */
const attempted = new WeakMap<Editor, Map<string, string>>();

/**
 * Only every-missed-date series with materializable days require a background write.
 * @param editor - Active workspace.
 * @param page - Screen that must still own the workspace.
 */
function check(editor: Editor, page: HTMLElement): void {
  if (!page.isConnected) return;
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const defer = busy() || !!page.querySelector("dialog[open]");
  timer = window.setTimeout(
    () => check(editor, page),
    defer ? 1000 : midnight.getTime() - now.getTime() + 100,
  );
  if (defer) return;
  const day = today();
  const seen = attempted.get(editor) ?? new Map<string, string>();
  const due = editor.drafts.data.workflows!.taskflow!.series.find(
    (series) => seen.get(series.taskId) !== day && missedDate(series, day),
  );
  if (due) {
    attempted.set(editor, seen.set(due.taskId, day));
    save(editor, "taskflow", { kind: "sync", taskId: due.taskId, today: day });
  }
}

/**
 * Add task workflow commands for a compatible repository.
 * @param editor - Active workspace.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (!data.workflows?.taskflow) return;
  const counts = document.querySelector(".week-subhead .week-counts");
  if (counts) {
    const label = node("label", "", "week-filter");
    const check = node("input");
    check.type = "checkbox";
    check.id = "flow-show-closed";
    check.checked = editor.calendar.showClosed !== false;
    check.onchange = () => {
      editor.calendar.showClosed = check.checked;
      editor.paint("week-filters");
    };
    label.append(check, text("flowShowClosed"));
    counts.before(label);
  }
  window.clearTimeout(timer);
  if (
    data.writable &&
    data.workflows.taskflow.series.some((series) => !series.ended && series.rule.missed === "all")
  ) {
    const page = document.querySelector("main")!;
    timer = window.setTimeout(() => check(editor, page), 0);
  }
}
