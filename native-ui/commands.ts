/** @file A keyboard-first, snapshot-bound command menu over the active document. */
import { actions, shortcuts, type Choice } from "./command-actions";
import { visit } from "./command-recent";
import { rememberFocus } from "./command-focus";
import { results } from "./command-results";
import type { Editor } from "./editor";
import { busy, element, status } from "./elements";
import { command } from "./features";
import { capture } from "./inbox";
import { matchesCapture } from "./inbox-shortcut";
import { layoutState } from "./tabs";
import { text } from "./labels";
import { glyph } from "./symbol";
import { node } from "./week-controls";

/** Listen at the workspace boundary, after more specific controls have had their turn.
 * @param editor - Current owner of the newly mounted workspace.
 * @param host - Replaced on tab changes, repository changes and redraws.
 * @param find - Expand the navigation rail and focus its search.
 */
export function bindCommands(editor: Editor, host: HTMLElement, find: () => void): void {
  visit(editor);
  const trigger = element("search-shortcut");
  trigger.title = text("commandMenu");
  trigger.setAttribute("aria-label", trigger.title);
  trigger.onmousedown = (event) => event.preventDefault();
  trigger.onclick = () => new Menu(editor, host, find).open();
  host.onkeydown = (event) => {
    if (event.defaultPrevented || event.isComposing || event.repeat || !host.isConnected || busy())
      return;
    if (host.querySelector("dialog[open], [data-composing=true], .mention-picker")) return;
    if (matchesCapture(event)) {
      event.preventDefault();
      capture(editor);
    } else if (paletteKey(event)) {
      event.preventDefault();
      trigger.click();
    }
  };
}

/** Reject mixed modifier chords before taking ownership of a shortcut.
 * @param event - Unconsumed local key press.
 * @returns Whether to open commands.
 */
function paletteKey(event: KeyboardEvent): boolean {
  return (
    event.ctrlKey !== event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "k"
  );
}

/** Keep all callbacks scoped to this dialog and the original committed data. */
class Menu {
  private panel = node("dialog", "", "feature-dialog");
  private input = node("input");
  private list = node("div");
  private notice = node("div", "", "command-notice");
  private restore = rememberFocus();
  private reference = false;
  private index = 0;
  private moved = false;
  private choices: Choice[] = [];
  private current: () => boolean;
  private help = command(text("commandKeys"), () => this.toggle());

  /** Bind identity before any asynchronous indexing.
   * @param editor - Tab controller.
   * @param host - Original workspace.
   * @param find - Return to sidebar search.
   */
  constructor(
    private editor: Editor,
    private host: HTMLElement,
    private find: () => void,
  ) {
    const data = editor.drafts.data;
    const selected = editor.selected;
    const revision = data.revision;
    const view = editor.view;
    const tab = layoutState(editor)?.id;
    const repository = data.repositoryId;
    this.current = () =>
      host.isConnected &&
      data === editor.drafts.data &&
      revision === data.revision &&
      editor.selected === selected &&
      editor.view === view &&
      tab === layoutState(editor)?.id &&
      data.repositoryId === repository;
  }

  /** Use modal focus containment with an explicit cancellation path for every host. */
  open(): void {
    const { panel, input, list, host } = this;
    if (!host.isConnected || busy() || host.querySelector("dialog[open]")) return;
    panel.id = "command-menu";
    panel.setAttribute("aria-label", text("commandMenu"));
    const head = node("div", "", "command-bar");
    input.id = "command-query";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", "command-options");
    input.setAttribute("aria-expanded", "true");
    input.oninput = () => this.render();
    input.onkeydown = (event) => this.navigate(event);
    const close = command("Esc", () => this.dismiss());
    close.setAttribute("aria-label", text("commandReturn"));
    head.append(glyph("M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6"), input, close);
    list.id = "command-options";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", text("commandMatches"));
    this.notice.setAttribute("role", "status");
    const foot = node("div", "", "command-footer");
    foot.append(
      node("kbd", "↑ ↓"),
      text("commandChoose"),
      node("kbd", "↵"),
      text("commandRun"),
      this.help,
    );
    panel.append(head, list, this.notice, foot);
    panel.oncancel = (event) => {
      event.preventDefault();
      this.dismiss();
    };
    panel.onclick = (event) => {
      if (event.target === panel) this.dismiss();
    };
    host.append(panel);
    if (typeof panel.showModal === "function") panel.showModal();
    else panel.open = true;
    this.render();
    input.focus();
  }

  /** Close before running an action so any subsequent dialog can restore the original selection. */
  private dismiss(): void {
    if (typeof this.panel.close === "function") this.panel.close();
    else this.panel.dispatchEvent(new Event("close"));
    this.panel.remove();
    if (this.current()) this.restore();
  }

  /** Reset the query on entry to the keyboard reference or return to commands. */
  private toggle(): void {
    this.reference = !this.reference;
    this.input.value = "";
    this.render();
    this.input.focus();
  }

  /** Rebuild the first page without retargeting a deliberate keyboard selection.
   * @param finished - True when the current snapshot finishes indexing.
   */
  private render(finished = false): void {
    if (!this.panel.isConnected) return;
    this.help.textContent = text(this.reference ? "commandBack" : "commandKeys");
    this.input.placeholder = text(this.reference ? "commandHelp" : "commandHint");
    this.input.setAttribute("aria-label", text(this.reference ? "commandHelp" : "commandMenu"));
    const rows = actions(this.editor, this.find, () => this.toggle());
    if (!finished) this.moved = false;
    const selected = this.moved ? this.choices[this.index] : undefined;
    const found = results(
      this.editor,
      this.input.value,
      this.reference ? shortcuts(rows) : rows,
      this.reference,
      () => this.render(true),
    );
    this.choices = found.rows;
    this.list.replaceChildren();
    this.input.removeAttribute("aria-activedescendant");
    this.list.scrollTop = 0;
    this.notice.textContent = found.notice || (found.rows.length ? "" : text("commandSkip"));
    this.append();
    const index = selected
      ? this.choices.findIndex((row) => row.id === selected.id && row.detail === selected.detail)
      : 0;
    this.select(index);
  }

  /** Append another group when navigation reaches the end of the visible choices. */
  private append(): void {
    const first = this.list.childElementCount;
    for (let i = first; i < Math.min(this.choices.length, first + 40); i++) {
      const row = this.choices[i];
      const option = node("div");
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.id = "command-result-" + i;
      option.dataset.id = row.id;
      option.title = row.title + " · " + row.detail;
      option.append(node("span", row.title), node("small", row.detail));
      if (row.key) option.append(node("kbd", row.key));
      option.onmousedown = (event) => event.preventDefault();
      option.onclick = (event) => this.activate(row, event);
      this.list.append(option);
    }
    this.list.onscroll = () => {
      if (
        this.list.scrollTop + this.list.clientHeight >= this.list.scrollHeight - 4 &&
        this.list.childElementCount < this.choices.length
      )
        this.append();
    };
  }

  /** Reflect visible keyboard position through the combobox.
   * @param index - Requested ordinal.
   */
  private select(index: number): void {
    const next = Math.max(0, Math.min(index, this.choices.length - 1));
    while (next >= this.list.childElementCount && next < this.choices.length) this.append();
    this.list.children[this.index]?.setAttribute("aria-selected", "false");
    const item = this.list.children[next];
    if (!item) return;
    item.setAttribute("aria-selected", "true");
    this.input.setAttribute("aria-activedescendant", item.id);
    item.scrollIntoView?.({ block: "nearest" });
    this.index = next;
  }

  /** Never let Enter retarget a stale result after navigation or a background refresh.
   * @param row - Selected action or record.
   * @param event - Modifier keys select a second view or a new tab.
   */
  private activate(row: Choice | undefined, event: MouseEvent | KeyboardEvent): void {
    if (!row || !this.panel.isConnected) return;
    if (!this.current()) {
      this.dismiss();
      if (this.host.isConnected) status(text("commandStale"), true);
      return;
    }
    if (this.reference) return this.toggle();
    if (row.id === "commandKeys") return row.run();
    this.dismiss();
    if ((event.ctrlKey || event.metaKey) && row.tab) row.tab();
    else if (event.shiftKey && row.beside) row.beside();
    else row.run();
  }

  /** Leave text-editing keys and composition to the input.
   * @param event - Key inside the query.
   */
  private navigate(event: KeyboardEvent): void {
    if (event.isComposing || event.altKey) return;
    if (
      (event.ctrlKey || event.metaKey) &&
      (event.key !== "Enter" || event.ctrlKey === event.metaKey || event.shiftKey)
    )
      return;
    switch (event.key) {
      case "Escape":
        if (this.reference) this.toggle();
        else this.dismiss();
        break;
      case "ArrowUp":
        this.moved = true;
        this.select(this.index - 1);
        break;
      case "ArrowDown":
        this.moved = true;
        this.select(this.index + 1);
        break;
      case "Enter":
        this.activate(this.choices[this.index], event);
        break;
      case "?":
        if (this.input.value || this.reference) return;
        this.toggle();
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
