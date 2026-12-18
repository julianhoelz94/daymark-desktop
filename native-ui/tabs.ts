/** @file One live editor with independent tab drafts and host-scoped revision checks. */
import { send, type Workspace } from "./bridge";
import { type Editor } from "./editor";
import { busy, element, run, status } from "./elements";
import { errorMessage, text, type Label } from "./labels";
import {
  caption,
  display,
  remember,
  snapshot,
  tabIcon,
  tabItem,
  tabStrip,
  type TabView,
} from "./tab-view";

/** Changes since the last visible revision, including queued tab transfers and abandoned drafts. */
interface Update {
  current: Workspace | null;
  incoming: TabView[];
  recovered: TabView[];
  returning: boolean;
}

/**
 * Send only a local view edit. The host chooses the actual repository and any other window.
 * @param edit - Tab operation and its data.
 * @returns Response to a revision check, otherwise null.
 */
async function request(edit: Record<string, unknown>): Promise<Update | null> {
  return (await send({ kind: "tabs", edit })) as Update | null;
}

/**
 * A suspended tab can retain edits on several forms.
 * @param tab - Suspended state.
 * @returns Whether any checkpoint is needed.
 */
function dirty(tab: TabView): boolean {
  return !!(Object.keys(tab.drafts.forms).length || Object.keys(tab.drafts.images).length);
}

/**
 * Create one accessible command. Titles are always literal text.
 * @param id - Stable control identifier.
 * @param name - Localized caption.
 * @param action - Serialized operation to perform.
 * @returns Control ready for the tab strip or confirmation prompt.
 */
function button(id: string, name: string, action: () => Promise<void>): HTMLButtonElement {
  const node = document.createElement("button");
  node.id = id;
  node.type = "button";
  node.textContent = name;
  node.title = name;
  node.onclick = () => run(action);
  return node;
}

/**
 * Give each compact command a localized name even when only its icon is visible.
 * @param id - Stable control and shape identifier.
 * @param key - Action key for the accessible label and tooltip.
 * @param action - Serialized operation performed on activation.
 * @returns Native keyboard button with a decorative glyph.
 */
function command(
  id: "tab-close" | "tab-new" | "tab-detach" | "tab-return",
  key: Label,
  action: () => Promise<void>,
): HTMLButtonElement {
  const node = button(id, text(key), action);
  node.setAttribute("aria-label", node.title);
  node.className = "tab-command";
  node.replaceChildren(tabIcon(id));
  return node;
}

/** One controller per binding. A preview temporarily detaches its original controls. */
class WindowTabs {
  private view: TabView;
  private others: TabView[] = [];
  private files = new Set<string>();
  private restored = new Set<string>();
  private returning = false;
  private hint?: Label;
  private order: string[] = [];
  private timer = 0;
  private interval = 0;
  private input = 0;
  private composing = false;
  private closing = false;
  private polling = false;
  private update: Update | null = null;
  private bar!: HTMLElement;
  private listeners = new AbortController();

  /** Bind revision and close notifications exactly once. @param editor - Active workspace. */
  constructor(readonly editor: Editor) {
    this.view = snapshot(editor);
    const options = { signal: this.listeners.signal };
    document.addEventListener(
      "focusout",
      (event) => {
        if (this.bar.isConnected) remember(event.target, this.view.cursor);
      },
      options,
    );
    document.addEventListener(
      "compositionstart",
      () => {
        this.composing = true;
      },
      options,
    );
    document.addEventListener(
      "compositionend",
      () => {
        this.composing = false;
      },
      options,
    );
    window.addEventListener("focus", () => this.check(), options);
    window.addEventListener("pageshow", () => this.check(), options);
    window.addEventListener("daymark-close", () => this.leave(), options);
    this.interval = window.setInterval(() => this.check(), 1000);
    this.editor.drafts.changed = () => this.changed();
    queueMicrotask(() => this.check());
  }

  /** Release every listener when the file is replaced, closed or its last window exits. */
  dispose(): void {
    window.clearInterval(this.interval);
    window.clearTimeout(this.timer);
    this.listeners.abort();
    this.editor.drafts.changed = undefined;
  }

  /** Check inactive tabs too before any destructive user action. @returns Whether edits are pending. */
  dirty(): boolean {
    return this.editor.drafts.dirty || this.others.some(dirty);
  }

  /** Check inactive tabs without switching them. @param test - Draft predicate. @returns Whether any match. */
  suspended(test: (state: TabView["drafts"]) => boolean): boolean {
    return this.others.some((tab) => test(tab.drafts));
  }

  /** Explicit discard removes only this window's acknowledged checkpoints. */
  async discard(): Promise<void> {
    window.clearTimeout(this.timer);
    for (const id of this.files) await this.clear(id);
  }

  /** Clear a reconciled draft. @param id - Tab identifier validated again in the host. */
  private async clear(id: string): Promise<void> {
    if (this.files.has(id)) {
      await request({ kind: "clear", id });
      this.files.delete(id);
    }
  }

  /** Update the checkpoint indicator without taking focus from a live editor. @param key - Status key. */
  private indicator(key?: Label): void {
    this.hint = key;
    const node = this.bar.querySelector("#draft-state");
    if (node) {
      node.textContent = key ? text(key) : "";
      node.classList.toggle("tab-failure", key === "tabLost");
    }
  }

  /** Debounce typing. A newer input prevents an older acknowledgement from claiming success. */
  private changed(): void {
    this.input++;
    this.indicator("tabPending");
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.autosave(), this.editor.drafts.dirty ? 350 : 0);
  }

  /** Save after composition, preview, or an active write has finished. */
  private async autosave(): Promise<void> {
    if (!this.idle()) {
      this.timer = window.setTimeout(() => this.autosave(), 350);
      return;
    }
    try {
      await this.save();
    } catch {
      this.indicator("tabLost");
    }
  }

  /** Flush the latest visible tab before suspension or explicit native shutdown. */
  private async save(): Promise<void> {
    window.clearTimeout(this.timer);
    const generation = this.input;
    const view = (this.view = snapshot(this.editor, this.view));
    if (dirty(view)) {
      this.files.add(view.id);
      await request({ kind: "save", view });
    } else await this.clear(view.id);
    if (generation === this.input && view.id === this.view.id)
      this.indicator(this.files.has(view.id) ? "tabDraft" : undefined);
  }

  /** Protect a pending transaction or composition before accepting a native close. */
  private async leave(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      while (busy() || this.composing) {
        await new Promise((resolve) => window.setTimeout(resolve, 30));
      }
      if (this.listeners.signal.aborted) return;
      await run(async () => {
        if (!this.bar.isConnected) await requestCancel();
        await this.save();
        await request({ kind: "leave" });
        this.dispose();
      });
    } finally {
      this.closing = false;
    }
  }

  /** Skip reads while hidden behind a preview or while the active editor is composing. @returns Whether safe to refresh. */
  private idle(): boolean {
    return (
      this.bar.isConnected &&
      !this.composing &&
      !this.closing &&
      !this.listeners.signal.aborted &&
      !busy()
    );
  }

  /** Coalesce wake and timer requests. Hold a completed response while a modal or write is active. */
  private async check(): Promise<void> {
    if (this.polling || !this.idle()) return;
    this.polling = true;
    try {
      this.update ??= await request({ kind: "check", revision: this.editor.drafts.data.revision });
      if (!this.idle() || !this.update) return;
      const update = this.update;
      this.update = null;
      this.apply(update);
    } catch (error) {
      if (this.idle()) status(errorMessage(error), true);
    } finally {
      this.polling = false;
    }
  }

  /** Refresh saved rows without losing current selection or local text. @param update - Window-scoped reply. */
  private apply(update: Update): void {
    const data = this.editor.drafts.data;
    const latest = update.current;
    const refresh =
      latest && latest.repositoryId === data.repositoryId && latest.revision > data.revision;
    const changed = this.returning !== update.returning;
    this.returning = update.returning;
    for (const tab of [...update.recovered, ...update.incoming]) {
      if (dirty(tab)) this.files.add(tab.id);
      this.others.push(tab);
    }
    for (const tab of update.recovered) this.restored.add(tab.id);
    if (refresh) this.editor.drafts.data = latest;
    if (update.incoming.length && !this.editor.drafts.dirty) {
      const next = this.others.pop()!;
      if (!this.returning) this.others.push(snapshot(this.editor, this.view));
      this.open(next);
    } else if (refresh) {
      this.editor.rearm =
        document.querySelector<HTMLElement>(
          ".composer[data-pending] textarea, #meeting-form[data-pending] #meeting",
        )?.id ?? "";
      this.open(snapshot(this.editor, this.view));
      this.editor.rearm = "";
    } else if (changed || update.incoming.length || update.recovered.length) this.render();
  }

  /** Restore one editor in place while sharing the latest saved data. @param tab - Selected view. */
  private open(tab: TabView): void {
    if (this.view.id !== tab.id) this.hint = this.files.has(tab.id) ? "tabDraft" : undefined;
    this.view = tab;
    this.restored.delete(tab.id);
    display(this.editor, tab);
  }

  /** Suspend the current tab and switch to another. @param tab - Existing or newly opened tab. */
  private async select(tab: TabView): Promise<void> {
    if (tab.id === this.view.id) return;
    await this.save();
    this.others = this.others.filter((item) => item.id !== tab.id);
    this.others.push(this.view);
    this.open(tab);
  }

  /** Move, never duplicate, a tab. @param kind - Direction relative to its original window. */
  private async transfer(kind: "detach" | "return"): Promise<void> {
    await this.save();
    await request({ kind, view: this.view });
    this.files.delete(this.view.id);
    if (kind === "return" && !this.others.length) {
      await request({ kind: "leave" });
      this.dispose();
    } else {
      this.open(
        this.others.pop() ?? { ...snapshot(this.editor), view: "week", selected: "", reply: "" },
      );
    }
  }

  /** Close one tab only after explicit discard when there is unsent input. */
  private async close(): Promise<void> {
    /** Forget only this tab and resume its neighbor. */
    const discard = async () => {
      window.clearTimeout(this.timer);
      await this.clear(this.view.id);
      this.open(this.others.pop()!);
    };
    if (!this.editor.drafts.dirty) return discard();
    const keep = button("tab-keep", text("tabKeep"), async () => {
      this.render();
      const current = this.bar.querySelector<HTMLElement>("[aria-current]")!;
      window.setTimeout(() => current.focus(), 0);
    });
    this.bar.replaceChildren(
      text("tabUnsaved"),
      button("tab-discard", text("tabDiscard"), discard),
      keep,
    );
    // Let run() release the inert screen before focusing the non-destructive choice.
    window.setTimeout(() => keep.focus(), 0);
  }

  /** Draw the tab switcher after every workspace render. */
  render(): void {
    this.bar = element("tabs");
    this.bar.replaceChildren();
    this.bar.setAttribute("role", "navigation");
    this.bar.setAttribute("aria-label", text("tabBar"));
    this.view = snapshot(this.editor, this.view);
    const all = [...this.others, this.view];
    const slots = new Set(all.map((t) => t.id));
    this.order = [...new Set([...this.order.filter((id) => slots.has(id)), ...slots])];
    all.sort((a, b) => this.order.indexOf(a.id) - this.order.indexOf(b.id));
    const strip = tabStrip();
    for (const [index, tab] of all.entries()) {
      const title = caption(this.editor, tab);
      const name = this.restored.has(tab.id) ? text("tabRecovered") + " · " + title : title;
      const node = button("tab-" + tab.id, name, () => this.select(tab));
      const item = tabItem(node, tab.view, index + 1);
      strip.append(item);
      if (tab === this.view) {
        node.setAttribute("aria-current", "page");
        item.classList.add("tab-active");
        if (this.others.length) item.append(command("tab-close", "tabClose", () => this.close()));
      }
    }
    const indicator = document.createElement("span");
    indicator.id = "draft-state";
    indicator.setAttribute("role", "status");
    this.bar.append(
      strip,
      command("tab-new", "tabNew", () => this.select(snapshot(this.editor))),
      indicator,
      command("tab-detach", "tabDetach", () => this.transfer("detach")),
    );
    if (this.returning)
      this.bar.append(command("tab-return", "tabReturn", () => this.transfer("return")));
    this.indicator(this.hint);
    // Reveal the active tab without changing the document or editor scroll position.
    const selected = strip.querySelector<HTMLElement>(".tab-active")!;
    strip.scrollLeft = selected.offsetLeft + selected.offsetWidth - strip.clientWidth;
  }
}

/** Cancel a preview before requesting a host-side checkpoint at native shutdown. */
async function requestCancel(): Promise<void> {
  await send({ kind: "cancelPreview" });
}

let active: WindowTabs | undefined;

/** Draw active tabs, disposing any replaced binding. @param editor - Current host-bound editor. */
export function tabs(editor: Editor): void {
  if (active?.editor !== editor) {
    active?.dispose();
    active = editor.drafts.data.tabsEnabled ? new WindowTabs(editor) : undefined;
  }
  active?.render();
}

/** Check every tab before changing files. @param editor - Workspace to inspect. @returns Whether any edits are pending. */
export function hasDrafts(editor: Editor): boolean {
  return active?.editor === editor ? active.dirty() : editor.drafts.dirty;
}

/**
 * Check pending fields in other tabs belonging to this editor.
 * @param editor - Current repository binding.
 * @param test - Draft predicate.
 * @returns Whether a suspended draft needs protection.
 */
export function suspended(editor: Editor, test: (state: TabView["drafts"]) => boolean): boolean {
  return active?.editor === editor && active.suspended(test);
}

/** Remove this window's draft files after user confirmation. @param editor - Workspace being closed. */
export async function discardTabs(editor: Editor): Promise<void> {
  if (active?.editor === editor) await active.discard();
}

/** Unsubscribe before returning to the picker. @param editor - Workspace leaving the screen. */
export function disposeTabs(editor: Editor): void {
  if (active?.editor === editor) {
    active.dispose();
    active = undefined;
  }
}
