/** @file Pinned and side-by-side views of one window's independently checkpointed tabs. */
import type { Editor } from "./editor";
import { busy, element, run, status } from "./elements";
import { text } from "./labels";
import { pane } from "./layout-pane";
import { type SavedLayout } from "./layout-store";
import { relatedTab, resolveTab, sameTab } from "./layout-target";
import { restore, snapshot, tabIcon, type TabView } from "./tab-view";

/** Commands shared by toolbar buttons, shortcuts and the command palette. */
export type LayoutCommand = "pin" | "split" | "close" | "swap";

/** Only identity and visible toggles are exposed to the command palette. */
export interface LayoutState {
  layoutEnabled: boolean;
  id: string;
  pinned: boolean;
  split: boolean;
}

/**
 * Normalize primary-modifier shortcuts without intercepting text entry or modal shortcuts.
 * @param event - Workspace key press.
 * @returns One explicit tab action, if matched.
 */
function shortcut(event: KeyboardEvent): LayoutCommand | undefined {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey) return;
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === "F6") return "swap";
  if (
    event.ctrlKey === event.metaKey ||
    !event.shiftKey ||
    event.metaKey !== navigator.platform.startsWith("Mac")
  )
    return;
  if (event.key.toLowerCase() === "p") return "pin";
  if (event.code === "Backslash" || event.key === "|") return "split";
}

/** Presentation state of one repository-bound tab collection. */
export class Layout {
  pinned = new Set<string>();
  split?: string;
  order: string[] = [];
  readonly available: boolean;

  /**
   * Install local shortcuts only on hosts that understand layout state.
   * @param editor - Active editable document.
   * @param signal - Window binding lifetime.
   * @param idle - Guard against modals, background work and composition.
   * @param perform - Dispatch to the current tab rather than one captured at creation.
   */
  constructor(
    private editor: Editor,
    signal: AbortSignal,
    idle: () => boolean,
    private perform: (action: LayoutCommand) => boolean,
  ) {
    this.available = editor.drafts.data.schemaVersion >= 5;
    if (this.available)
      document.addEventListener(
        "keydown",
        (event) => {
          const action = shortcut(event);
          if (action && idle() && perform(action)) event.preventDefault();
        },
        { signal },
      );
  }

  /** Read an initial arrangement. @param layout - Validated positions from this device. */
  load(layout: SavedLayout): void {
    this.order = layout.tabs.map((tab) => tab.id);
    this.pinned = new Set(layout.pinned);
    this.split = layout.split;
  }

  /**
   * Resource previews open in the library. Release them when dismissed so they cannot strand a tab.
   * @param others - Background documents.
   * @returns Retained tabs, including any with unsubmitted data.
   */
  keep(others: TabView[]): TabView[] {
    return others.filter(
      (tab) =>
        tab.companion?.kind !== "resource" ||
        this.split === tab.id ||
        this.pinned.has(tab.id) ||
        Object.keys(tab.drafts.forms).length ||
        Object.keys(tab.drafts.images).length,
    );
  }

  /**
   * Preserve position across switching, putting pinned documents first.
   * @param view - Active editor.
   * @param others - Background tabs in most-recently-used order.
   * @returns Visual order, independent of activation history.
   */
  ordered(view: TabView, others: TabView[]): TabView[] {
    const all = [...others, view];
    const slots = new Set(all.map((tab) => tab.id));
    this.pinned = new Set([...this.pinned].filter((id) => slots.has(id)));
    if (this.split && (view.id === this.split || !slots.has(this.split))) this.split = undefined;
    this.order = [...new Set([...this.order.filter((id) => slots.has(id)), ...slots])];
    return all.sort(
      (a, b) =>
        Number(this.pinned.has(b.id)) - Number(this.pinned.has(a.id)) ||
        this.order.indexOf(a.id) - this.order.indexOf(b.id),
    );
  }

  /**
   * Save only view positions, with no draft field values or embedded bytes.
   * @param view - Active tab identity.
   * @param others - Suspended tabs, including the reference.
   * @param visible - Ignore cursor positions from an unrelated preview.
   * @returns Sanitized host layout.
   */
  capture(view: TabView, others: TabView[], visible: boolean): SavedLayout {
    const active = snapshot(this.editor, view, visible);
    const tabs = this.ordered(active, others).map((tab) => ({
      ...tab,
      cursor: { ...tab.cursor },
      drafts: { forms: {}, images: {} },
    }));
    return { version: 1, active: view.id, tabs, pinned: [...this.pinned], split: this.split };
  }

  /** Enforce the persisted layout capacity before creating a tab. @param count - Number of suspended tabs. @returns Whether there is room. */
  space(count: number): boolean {
    if (!this.available || count < 63) return true;
    status(text("layoutLimit"), true);
    return false;
  }

  /**
   * Open or reuse a reference, leaving the active editor mounted and its draft intact.
   * @param others - Suspended tabs in this window.
   * @param kind - Searched or filed record kind.
   * @param id - Stable record ID in this repository.
   * @returns Whether the destination was available.
   */
  beside(others: TabView[], kind: string, id: string): boolean {
    if (!this.available) return false;
    const target = resolveTab(this.editor, kind, id);
    if (!target) return false;
    const tab = others.find((item) => sameTab(item, target));
    if (!tab) {
      if (!this.space(others.length)) return false;
      others.push(target);
    }
    this.split = (tab ?? target).id;
    return true;
  }

  /**
   * Toggle a presentation control, without moving or copying edits.
   * @param action - Chosen command.
   * @param view - Current editor.
   * @param others - Suspended views.
   * @param select - Deferred normal tab switch, with checkpoint before swap.
   * @returns Whether the command was applicable.
   */
  change(
    action: LayoutCommand,
    view: TabView,
    others: TabView[],
    select: (tab: TabView) => Promise<void>,
  ): boolean {
    if (!this.available) return false;
    if (action === "swap") {
      const other = others.find((tab) => tab.id === this.split);
      if (!other || busy()) return false;
      void run(() => select(other));
      return true;
    }
    if (action === "pin") {
      if (!this.pinned.delete(view.id)) this.pinned.add(view.id);
    } else if (this.split) {
      this.split = undefined;
    } else if (action === "split") {
      if (!others.length) others.push(relatedTab(this.editor));
      this.split = others.at(-1)!.id;
    } else return false;
    return true;
  }

  /**
   * Mark each pinned tab and the reference tab visually and in its accessible name.
   * @param tab - Current item.
   * @param title - Existing tab selector.
   */
  mark(tab: TabView, title: HTMLButtonElement): void {
    if (tab.id === this.split) {
      title.classList.add("layout-side");
      title.title = text("layoutSide", { title: title.title });
    }
    if (this.pinned.has(tab.id)) {
      title.title = text("layoutPinned", { title: title.title });
      title.querySelector("svg")!.replaceWith(tabIcon("tab-pin"));
    }
    title.setAttribute("aria-label", title.title);
  }

  /**
   * Add compact toggles and the optional companion to the current DOM.
   * @param view - Active tab.
   * @param all - Visible tab order.
   */
  draw(view: TabView, all: TabView[]): void {
    if (!this.available) return;
    const active = this.pinned.has(view.id);
    for (const action of ["pin", "split"] as const) {
      this.toggle(action, active);
    }
    const others = all.filter((tab) => tab !== view);
    /** Keep focus in the reference picker after changing tabs. @param id - Suspended tab ID. */
    const choose = (id: string) => {
      this.split = id;
      pane(this.editor, others, id, this.perform, choose);
      document.querySelector<HTMLSelectElement>("#layout-pane select")!.focus({ preventScroll: true });
    };
    pane(this.editor, others, this.split, this.perform, choose);
  }

  /** Add one toolbar control. @param action - Button command. @param active - Pin state of the primary tab. */
  private toggle(action: "pin" | "split", active: boolean): void {
    const on = action === "pin" ? active : !!this.split;
    const button = document.createElement("button");
    button.id = "tab-" + action;
    button.type = "button";
    button.className = "tab-command";
    button.title =
      action === "pin"
        ? text(on ? "layoutUnpin" : "layoutPin")
        : text(on ? "layoutClose" : "layoutSplit");
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(on));
    const primary = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
    button.setAttribute("aria-keyshortcuts", primary + "+Shift+" + (action === "pin" ? "P" : "\\"));
    button.append(tabIcon(action === "pin" ? "tab-pin" : "tab-split"));
    button.onclick = () => {
      this.perform(action);
      element(button.id).focus({ preventScroll: true });
    };
    element("draft-state").before(button);
  }

  /** Return to a draft after closing the companion with a pane control. @param view - Visible tab. */
  refocus(view: TabView): void {
    restore(view.cursor);
    if (document.activeElement === document.body) element("tab-split").focus({ preventScroll: true });
  }
}
