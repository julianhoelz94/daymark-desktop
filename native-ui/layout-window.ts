/** @file One live editor with independent tab drafts and host-scoped revision checks. */
import { send, type Workspace } from "./bridge";
import { type Editor } from "./editor";
import { busy, element, run, status } from "./elements";
import { errorMessage, text, type Label } from "./labels";
import { display, remember, snapshot, type TabView } from "./tab-view";

import { button, command, drawStrip, outline } from "./layout-strip";
import { Layout, type LayoutCommand, type LayoutState } from "./layout";
import { LayoutStore, resume, dirty, arrange, type SavedLayout } from "./layout-store";
import { openResource } from "./resources";
import { resolveTab } from "./layout-target";
import { setCaptureShortcut, setGlobalCapture } from "./inbox-shortcut";

/** Changes since the last visible revision, including queued tab transfers and abandoned drafts. */
interface Update {
  current: Workspace | null;
  incoming: TabView[];
  recovered: TabView[];
  returning: boolean;
  shortcut?: string;
  globalCapture?: boolean;
  draftDamaged?: boolean;
  layout?: SavedLayout;
  layoutEnabled?: boolean;
  layoutDamaged?: boolean;
}

/**
 * Send only a local view edit. The host chooses the actual repository and any other window.
 * @param edit - Tab operation and its data.
 * @returns Response to a revision check, otherwise null.
 */
async function request(edit: Record<string, unknown>): Promise<Update | null> {
  return (await send({ kind: "tabs", edit })) as Update | null;
}

/** One controller per binding. A preview temporarily detaches its original controls. */
export class WindowTabs {
  private view: TabView;
  private others: TabView[] = [];
  private files = new Set<string>();
  private restored = new Set<string>();
  private returning = false;
  private hint?: Label;
  private layout: Layout;
  private store: LayoutStore;
  private timer = 0;
  private interval = 0;
  private input = 0;
  private composing = false;
  private closing = false;
  private polling = false;
  private update: Update | null = null;
  private bar!: HTMLElement;
  private listeners = new AbortController();
  private shapes =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver((entries) => entries.forEach(({ target }) => outline(target)));

  /** Bind revision and close notifications exactly once. @param editor - Active workspace. */
  constructor(readonly editor: Editor) {
    this.view = snapshot(editor);
    const options = { signal: this.listeners.signal };
    this.layout = new Layout(
      editor,
      options.signal,
      () => this.idle(),
      (action) => this.command(action),
    );
    this.store = new LayoutStore(
      options.signal,
      () => this.idle(),
      () => this.layout.capture(this.view, this.others, this.bar.isConnected),
      (layout) => request({ kind: "layout", layout }),
      () => this.indicator(this.hint),
    );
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
    this.editor.drafts.checkpoint = async () => {
      if (this.files.has(this.view.id)) await this.save();
    };
    queueMicrotask(() => this.check());
  }

  /** Release every listener when the file is replaced, closed or its last window exits. */
  dispose(): void {
    this.shapes?.disconnect();
    window.clearInterval(this.interval);
    window.clearTimeout(this.timer);
    this.listeners.abort();
    this.editor.drafts.changed = undefined;
    this.editor.drafts.checkpoint = undefined;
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
    await this.store.flush(true);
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
    if (this.store.pending && key === "tabDraft") key = "tabPending";
    const node = this.bar.querySelector<HTMLElement>("#draft-state");
    if (node) {
      node.textContent = key ? text(key) : "";
      node.title = node.textContent;
      node.classList.toggle("tab-failure", key === "tabLost");
    }
  }

  /** Debounce typing. A newer input prevents an older acknowledgement from claiming success. */
  private changed(): void {
    this.input++;
    this.restored.delete(this.view.id);
    this.store.schedule();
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
    const view = (this.view = snapshot(this.editor, this.view, this.bar.isConnected));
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
        await this.store.flush(true);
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
      !document.querySelector("dialog[open]") &&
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
    if (update.shortcut) setCaptureShortcut(update.shortcut);
    setGlobalCapture(update.globalCapture);
    const data = this.editor.drafts.data;
    const latest = update.current;
    const refresh =
      latest && latest.repositoryId === data.repositoryId && latest.revision > data.revision;
    const changed = this.returning !== update.returning;
    this.returning = update.returning;
    for (const tab of [...update.recovered, ...update.incoming]) {
      if (dirty(tab)) this.files.add(tab.id);
    }
    for (const tab of update.recovered) this.restored.add(tab.id);
    if (refresh) this.editor.drafts.data = latest;
    const resumed = this.resume(update);
    if (update.draftDamaged) status(text("draft_damaged"), true);
    if (resumed) return;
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

  /** Merge a validated one-shot layout without replacing input entered during startup.
   * @param update - Window-scoped initial state or later messages.
   * @returns Whether restoring the active view already painted this revision.
   */
  private resume(update: Update): boolean {
    if (update.layoutEnabled) {
      this.store.enabled = true;
      this.store.schedule();
    }
    if (update.layoutDamaged) status(text("layoutDamaged"), true);
    if (!update.layout) {
      this.others.push(...update.recovered, ...update.incoming);
      return false;
    }
    const layout = update.layout;
    const tabs = resume(layout, update.recovered);
    this.layout.load(layout);
    const active = tabs.find((tab) => tab.id === layout.active)!;
    if (this.input || this.others.length) {
      this.others.push(...tabs, ...update.incoming);
      this.render();
    } else {
      this.others = [...tabs.filter((tab) => tab !== active), ...update.incoming];
      this.open(active, true);
    }
    return true;
  }

  /** Resolve the active tab for contextual commands. @returns Only public controls, if supported. */
  state(): LayoutState | undefined {
    if (!this.layout.available) return;
    const id = this.view.id;
    return {
      id,
      pinned: this.layout.pinned.has(id),
      split: !!this.layout.split,
      layoutEnabled: this.store.enabled,
    };
  }

  /** Dispatch a local toolbar action. @param action - Matching command. @returns Whether handled. */
  command(action: LayoutCommand): boolean {
    const refocus = !!document.activeElement?.closest("#layout-pane");
    if (!this.layout.change(action, this.view, this.others, (tab) => this.select(tab))) return false;
    if (action !== "swap") {
      this.render();
      if (refocus) this.layout.refocus(this.view);
    }
    return true;
  }

  /** Open a committed record in the second view. @param kind - Target type. @param id - Stable record ID. @returns Whether displayed. */
  beside(kind: string, id: string): boolean {
    if (!this.layout.beside(this.others, kind, id)) return false;
    this.render();
    return true;
  }

  /** Capture the tab positions for a device preset. @returns Only clean positions and identities. */
  preset(): SavedLayout | undefined {
    if (!this.store.enabled) return;
    return this.layout.capture(this.view, this.others, this.bar.isConnected);
  }

  /** Activate a host-validated preset. @param preset - Positions to merge. @returns Whether the switch succeeded. */
  async use(preset: SavedLayout): Promise<boolean> {
    if (!this.layout.available) return false;
    await this.save();
    const next = arrange(preset, [this.view, ...this.others]);
    if (!this.layout.space(next.tabs.length - 1)) return false;
    this.layout.load(next);
    this.others = next.tabs.filter((tab) => tab.id !== next.active);
    this.open(next.tabs.find((tab) => tab.id === next.active)!);
    return true;
  }

  /** Open a clean tab from search. @param kind - Record type. @param id - Stable key. @returns Whether handled. */
  newTab(kind: string, id: string): boolean {
    const tab = resolveTab(this.editor, kind, id);
    if (!tab || !this.idle() || !this.layout.space(this.others.length)) return false;
    void run(() => this.select(tab));
    return true;
  }

  /** Restore one editor in place while sharing the latest saved data.
   * @param tab - Selected view.
   * @param startup - Preserve the recovered label until the user visits the restored draft.
   */
  private open(tab: TabView, startup = false): void {
    if (this.view.id !== tab.id) this.hint = this.files.has(tab.id) ? "tabDraft" : undefined;
    this.view = tab;
    if (!startup) this.restored.delete(tab.id);
    display(this.editor, tab);
  }

  /** Suspend the current tab and switch to another. @param tab - Existing or newly opened tab. */
  private async select(tab: TabView): Promise<void> {
    if (tab.id === this.view.id) {
      if (this.restored.has(tab.id)) this.open(snapshot(this.editor, this.view));
      return;
    }
    if (tab.companion?.kind === "resource") return openResource(this.editor, tab.companion.id, true);
    await this.save();
    this.others = this.others.filter((item) => item.id !== tab.id);
    if (this.layout.split === tab.id) this.layout.split = this.view.id;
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
    const prompt = document.createElement("span");
    prompt.textContent = text("tabUnsaved");
    this.bar.setAttribute("aria-label", prompt.textContent);
    this.shapes?.disconnect();
    this.bar.replaceChildren(prompt, button("tab-discard", text("tabDiscard"), discard), keep);
    // Let run() release the inert screen before focusing the non-destructive choice.
    window.setTimeout(() => keep.focus(), 0);
  }

  /** Draw the tab switcher after every workspace render. */
  render(): void {
    this.shapes?.disconnect();
    this.bar = element("tabs");
    this.bar.replaceChildren();
    this.bar.setAttribute("role", "navigation");
    this.bar.setAttribute("aria-label", text("tabBar"));
    this.view = snapshot(this.editor, this.view);
    this.others = this.layout.keep(this.others);
    const all = this.layout.ordered(this.view, this.others);
    const strip = drawStrip(
      this.editor,
      all,
      this.view,
      this.restored,
      this.layout,
      (tab) => this.select(tab),
      () => this.close(),
      this.shapes,
    );
    const indicator = document.createElement("span");
    indicator.id = "draft-state";
    indicator.setAttribute("role", "status");
    this.bar.append(
      strip,
      command("tab-new", "tabNew", async () => {
        if (this.layout.space(this.others.length)) await this.select(snapshot(this.editor));
      }),
      indicator,
      command("tab-detach", "tabDetach", () => this.transfer("detach")),
    );
    if (this.returning)
      this.bar.append(command("tab-return", "tabReturn", () => this.transfer("return")));
    this.layout.draw(this.view, all);
    this.store.schedule(true);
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
