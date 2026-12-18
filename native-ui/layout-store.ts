/** @file Device-only tab arrangement. Draft contents always travel through their own channel. */
import { mutationId } from "./drafts";
import type { TabView } from "./tab-view";
import { status } from "./elements";
import { text } from "./labels";

/** A validated, versioned set of local positions. The host scopes it to one repository and history. */
export interface SavedLayout {
  version: 1;
  active: string;
  tabs: TabView[];
  pinned: string[];
  split?: string;
}

/**
 * Match abandoned drafts to positions by tab ID. A newer position must not replace newer text.
 * @param layout - Saved window, in visual order.
 * @param recovered - Newest independent draft checkpoints, possibly including detached tabs.
 * @returns Tabs with each checkpoint mounted exactly once.
 */
export function resume(layout: SavedLayout, recovered: TabView[]): TabView[] {
  const drafts = new Map(recovered.map((tab) => [tab.id, tab]));
  const tabs = layout.tabs.map((tab) => {
    const draft = drafts.get(tab.id);
    drafts.delete(tab.id);
    if (!draft) return tab;
    if (draft.view !== tab.view || draft.selected !== tab.selected) return draft;
    return { ...tab, drafts: draft.drafts, cursor: { ...draft.cursor, ...tab.cursor } };
  });
  return [...tabs, ...drafts.values()];
}

/**
 * Apply a template without claiming the draft ID of a detached or previously closed tab.
 * @param preset - Host-validated clean tab positions.
 * @param live - Current tabs, including all pending changes.
 * @returns A fresh arrangement, retaining each unsent draft once by tab ID.
 */
export function arrange(preset: SavedLayout, live: TabView[]): SavedLayout {
  const local = new Set(live.map((tab) => tab.id));
  const pending = new Map(live.filter(dirty).map((tab) => [tab.id, tab]));
  const keys = new Map<string, string>();
  const layout = structuredClone(preset);
  layout.tabs = layout.tabs.map((tab) => {
    const draft = pending.get(tab.id);
    pending.delete(tab.id);
    const id = local.has(tab.id) ? tab.id : mutationId();
    keys.set(tab.id, id);
    return draft ?? { ...tab, id, drafts: { forms: {}, images: {} } };
  });
  layout.tabs.push(...pending.values());
  layout.active = keys.get(layout.active)!;
  layout.pinned = layout.pinned.map((id) => keys.get(id)!);
  if (layout.split) layout.split = keys.get(layout.split)!;
  return layout;
}

/** Coalesce rapid selection changes, and serialize a final write before a deliberate close. */
export class LayoutStore {
  enabled = false;
  // Until the first tab check returns, a saved draft may still need a primary window layout.
  pending = true;
  private initialized = false;
  private generation = 0;
  private writing = 0;
  private urgent = false;
  private timer = 0;
  private last = "";

  /**
   * Observe view-only changes, including mouse selections and independently scrolling panels.
   * @param signal - File binding lifetime.
   * @param idle - Whether this repository is visible, composed and not busy.
   * @param capture - Copy only positions, never the active editor's body text.
   * @param write - Host operation serialized alongside draft checkpoints.
   * @param changed - Refresh the local acknowledgement indicator.
   */
  constructor(
    signal: AbortSignal,
    private idle: () => boolean,
    private capture: () => SavedLayout,
    private write: (layout: SavedLayout) => Promise<unknown>,
    private changed: () => void,
  ) {
    for (const event of ["scroll", "selectionchange", "change", "focusin", "select"]) {
      document.addEventListener(event, () => this.schedule(), { signal, capture: true });
    }
    signal.addEventListener("abort", () => {
      window.clearTimeout(this.timer);
      this.enabled = false;
    });
  }

  /** Resolve layout ownership once, including changes made while the host check was deferred.
   * @param primary - The host grants only the first window permission to persist this layout.
   */
  initialize(primary = false): void {
    if (this.initialized) return;
    this.initialized = true;
    this.enabled = primary;
    if (primary) this.schedule(true);
    else {
      this.pending = false;
      this.changed();
    }
  }

  /** Delay reads until selection restoration. @param structural - Flush tab and pane changes promptly. */
  schedule(structural = false): void {
    if (!this.enabled) return;
    this.generation++;
    this.urgent ||= structural;
    this.pending = true;
    this.changed();
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(
      async () => {
        if (!this.idle()) return this.schedule();
        try {
          await this.flush();
        } catch {
          status(text("layoutError"), true);
        }
      },
      this.urgent ? 24 : 400,
    );
  }

  /** Keep rejected writes eligible for retry. @param final - Re-encrypt on close even when only keys changed. */
  async flush(final = false): Promise<void> {
    window.clearTimeout(this.timer);
    if (!this.enabled) return;
    const generation = this.generation;
    const layout = this.capture();
    if (layout.tabs.length > 64) return status(text("layoutLimit"), true);
    const key = JSON.stringify(layout);
    // If a write is queued, a return to the last acknowledged state must be queued after it.
    if (final || this.last !== key || this.writing) {
      this.writing++;
      try {
        await this.write(layout);
        this.last = key;
      } finally {
        this.writing--;
      }
    }
    if (this.generation === generation) {
      this.pending = false;
      this.urgent = false;
      this.changed();
    }
  }
}

/**
 * A suspended tab can retain edits on several forms.
 * @param tab - Suspended state.
 * @returns Whether any checkpoint is needed.
 */
export function dirty(tab: TabView): boolean {
  return !!(Object.keys(tab.drafts.forms).length || Object.keys(tab.drafts.images).length);
}
