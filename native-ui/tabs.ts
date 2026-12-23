/** @file Public commands scoped to the current editor and its window. */
import type { Editor } from "./editor";
import type { LayoutCommand, LayoutState } from "./layout";
import type { SavedLayout } from "./layout-store";
import type { TabView } from "./tab-view";
import { WindowTabs } from "./layout-window";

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

/**
 * Open a record without disturbing a primary draft.
 * @param editor - Current repository binding.
 * @param kind - Search or filing target kind.
 * @param id - Stable repository-local record.
 * @returns Whether a valid second view was shown.
 */
export function openBeside(editor: Editor, kind: string, id: string): boolean {
  return active?.editor === editor && active.beside(kind, id);
}

/**
 * Dispatch an action only to its own window.
 * @param editor - Current repository binding.
 * @param action - Layout operation.
 * @returns Whether available.
 */
export function layoutCommand(editor: Editor, action: LayoutCommand): boolean {
  return active?.editor === editor && active.command(action);
}

/** Inspect the current tab. @param editor - Current repository binding. @returns Compact command state, if enabled. */
export function layoutState(editor: Editor): LayoutState | undefined {
  return active?.editor === editor ? active.state() : undefined;
}

/**
 * Start a separate tab for a saved destination.
 * @param editor - Current repository binding.
 * @param kind - Record type.
 * @param id - Stable record identity.
 * @returns Whether the target was available for activation.
 */
export function openInTab(editor: Editor, kind: string, id: string): boolean {
  return active?.editor === editor && active.newTab(kind, id);
}

/** Get device-only tab positions. @param editor - Current binding. @returns A clean layout when supported. */
export function namedLayout(editor: Editor): SavedLayout | undefined {
  return active?.editor === editor ? active.preset() : undefined;
}

/**
 * Switch layouts inside an existing command, preserving this window's pending input.
 * @param editor - Current repository binding.
 * @param layout - Validated positions from this device.
 * @returns Whether all tabs could be restored.
 */
export async function useLayout(editor: Editor, layout: SavedLayout): Promise<boolean> {
  return active?.editor === editor && active.use(layout);
}
