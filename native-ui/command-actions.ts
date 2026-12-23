/** @file Assemble commands from the active tab and the host's available operations. */
import { presets } from "./presets";
import { layoutCommand, layoutState } from "./tabs";
import type { Editor } from "./editor";
import { captureShortcut } from "./inbox-shortcut";
import { text, type Label } from "./labels";

/** A record or command, identified independently of its translated name. */
export interface Choice {
  id: string;
  title: string;
  detail: string;
  key?: string;
  run: () => void;
  beside?: () => void;
  tab?: () => void;
}

/** Platform-specific primary shortcut prefix.
 * @returns Key names appropriate for this window.
 */
function primary(): string {
  return navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+";
}

/** Offer actions provided by the currently mounted meeting only.
 * @param editor - Current document.
 * @returns Actions ordered by the writing shortcuts.
 */
function writing(editor: Editor): Choice[] {
  if (editor.view !== "meeting" || !editor.drafts.data.writable) return [];
  const actions: Choice[] = [];
  for (const [i, mode] of ["point", "note", "decision"].entries()) {
    const button = document.getElementById("compose-" + mode);
    if (!button || button.closest("[hidden]")) continue;
    actions.push({
      id: button.id,
      title: button.textContent!,
      detail: text("meetingDocument"),
      key: primary() + (i + 1),
      run: () => button.click(),
    });
  }
  return actions;
}

/** Use the same commands in discovery and execution, with stable local action names.
 * @param editor - Owning tab.
 * @param find - Expand the sidebar and focus its separate search.
 * @param help - Show the searchable keyboard reference.
 * @returns Commands in contextual priority order.
 */
export function actions(editor: Editor, find: () => void, help: () => void): Choice[] {
  const data = editor.drafts.data;
  const rows = writing(editor);
  /** Add a localized action.
   * @param name - Unique command label.
   * @param run - Execute after focus returns from the menu.
   * @param key - Optional binding.
   */
  function add(name: Label, run: () => void, key?: string): void {
    rows.push({ id: name, title: text(name), detail: text("commandType"), key, run });
  }
  /** Leave a draft through the same save barrier as normal navigation.
   * @param view - Creation form or calendar.
   */
  function show(view: "new-task" | "new-meeting" | "week"): void {
    /** Enter the new view after an active paragraph is acknowledged. */
    const next = () => editor.show(view);
    if (!editor.saveBeforeNavigation?.(next)) next();
  }
  if (document.getElementById("inbox-open")) {
    if (data.writable)
      add("commandCapture", () => document.getElementById("capture-open")?.click(), captureShortcut());
    add("commandInbox", () => document.getElementById("inbox-open")?.click());
  }
  if (data.writable && editor.destination()) {
    add("newTask", () => show("new-task"));
    add("newMeeting", () => show("new-meeting"));
  }
  if (editor.view !== "week") add("showWeek", () => show("week"));
  if (data.workflows?.resources)
    add("resource", () => document.getElementById("resources-open")?.click());
  workspaceCommands(editor, add);
  add("commandFind", find);
  add("commandKeys", help, "?");
  return rows;
}

/** Include help even for keys that belong only to a document or dialog.
 * @param rows - Available contextual commands.
 * @returns Read-only shortcut descriptions.
 */
export function shortcuts(rows: Choice[]): Choice[] {
  const combo = primary();
  const entries: [Label, string][] = [
    ["commandMenu", combo + "K"],
    ["commandReturn", "Esc"],
    ["commandChoose", "↑ ↓"],
    ["commandRun", "Enter"],
    ["commandNewTab", combo + "Enter"],
    ["commandBeside", "Shift+Enter"],
    ["commandLink", "@"],
    ["commandUndo", combo + "Z"],
    ["commandFile", combo + "Enter"],
    ["commandLine", "Shift+Enter"],
  ];
  return [
    ...rows.filter((row) => row.key),
    ...entries.map(([id, key]) => ({
      id,
      key,
      title: text(id),
      detail: text("commandKeys"),
      run: () => {},
    })),
  ];
}

/** Expose device actions only where this window has the corresponding capability.
 * @param editor - Current file controller.
 * @param add - Append an action to the ordered choices.
 */
function workspaceCommands(
  editor: Editor,
  add: (name: Label, run: () => void, key?: string) => void,
): void {
  const layout = layoutState(editor);
  if (layout) {
    if (layout.layoutEnabled) add("commandLayouts", () => presets(editor));
    add(
      layout.pinned ? "commandUnpin" : "commandPin",
      () => layoutCommand(editor, "pin"),
      primary() + "Shift+P",
    );
    add(
      layout.split ? "commandUnsplit" : "commandSplit",
      () => layoutCommand(editor, layout.split ? "close" : "split"),
      primary() + "Shift+\\",
    );
    if (layout.split) add("commandSwap", () => layoutCommand(editor, "swap"), "F6");
  }
}
