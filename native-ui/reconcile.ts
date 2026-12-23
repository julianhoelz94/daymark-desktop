/** @file Sync center and per-window delivery state. All polling reads this device only. */
import { transfer } from "./bridge";
import { connect, settled } from "./connect";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { command, dialog } from "./features";
import { dateTime, errorMessage, text, type Label } from "./labels";
import { add, compare, recent, type Conflict, type Received, type Selection } from "./reconcile-review";
import { hasDrafts } from "./tabs";
export { reconcileLabels } from "./reconcile-labels";

/** Only live methods are selectable. Backup schedules remain independent. */
type Method = "hosted" | "webdav";

/** Verified host projection. Null provider metadata is explicitly unavailable. */
export interface SyncState {
  repositoryId: string;
  historyId: string;
  revision: number;
  provider: Method | null;
  upload: number;
  download: number | null;
  confirmed: number | null;
  error: string | null;
  conflicts: Conflict[];
  devices: string[];
  received: Received[];
}

/**
 * A locally committed edit cannot become Synced until the provider confirms its exact ID.
 * @param state - Owner status for one file.
 * @returns Highest-priority status resource.
 */
export function delivery(state: SyncState): Label {
  if (state.conflicts.length) return "syncReview";
  if (!state.provider) return "syncLocal";
  if (state.error) return "syncCheck";
  if (!state.confirmed || state.upload || state.download) return "syncPending";
  return "syncConfirmed";
}

/**
 * Name the active connection without showing its endpoint or a credential.
 * @param provider - Enabled method.
 * @returns Visible name.
 */
function method(provider: Method | null): string {
  return text(!provider ? "syncOff" : provider === "hosted" ? "syncHosted" : "syncDav");
}

/**
 * Show pending local and remote work separately from confirmation, errors and backups.
 * @param panel - Current dialog.
 * @param state - Window's checked projection.
 */
function summary(panel: HTMLDialogElement, state: SyncState): void {
  add(panel, "h3", text(delivery(state)));
  const metrics = add(panel, "dl");
  metrics.className = "sync-summary";
  for (const [name, value] of [
    ["syncMethod", method(state.provider)],
    ["syncConfirmedAt", state.confirmed ? dateTime(state.confirmed) : text("syncNoConfirmation")],
    ["syncUpload", state.upload],
    ["syncDownload", state.download ?? text("syncUnavailable")],
    ["syncConflicts", state.conflicts.length],
  ] as const) {
    const cell = add(metrics, "div");
    add(cell, "dt", text(name));
    add(cell, "dd", String(value));
  }
  if (state.error) add(panel, "p", errorMessage(new Error(state.error))).className = "sync-notice";
  if (!state.provider) add(panel, "p", text("syncLocalHint"));
}

/**
 * Keep account pairing, reconnect and explicit sync in the same provider-specific flow.
 * @param panel - Current dialog.
 * @param editor - Active workspace.
 * @param state - Window's checked projection.
 */
function connections(panel: HTMLDialogElement, editor: Editor, state: SyncState): void {
  const actions = add(panel, "div");
  actions.className = "sync-actions";
  /**
   * Route a deliberate provider command, guarding any in-progress writing first.
   * @param label - Visible name.
   * @param provider - Active or chosen provider.
   * @param action - Specific connection intent.
   */
  function button(label: string, provider: Method, action: Parameters<typeof connect>[2]) {
    actions.append(
      command(label, () => {
        if (hasDrafts(editor)) {
          status(text("syncCheckDraft"), true);
          return;
        }
        panel.close();
        connect(editor, provider, action);
      }),
    );
  }
  if (!state.provider) {
    for (const option of ["webdav", "hosted"] as const) button(method(option), option, "pair");
  } else {
    button(text("syncNow"), state.provider, "sync");
    if (state.error) button(text("syncRetry"), state.provider, "pair");
    button(text("syncSettings"), state.provider, "settings");
    button(text("syncDisconnect"), state.provider, "disconnect");
  }
}

/**
 * A decision carries only the chosen side and the revision on screen.
 * @param panel - Current comparison.
 * @param editor - Bound workspace.
 * @param revision - Reviewed head revision.
 * @param id - Stable pending change ID.
 * @param choice - Selected side.
 */
async function resolve(
  panel: HTMLDialogElement,
  editor: Editor,
  revision: number,
  id: string,
  choice: Selection,
): Promise<void> {
  if (hasDrafts(editor)) {
    status(text("syncCheckDraft"), true);
    return;
  }
  try {
    await transfer<SyncState>("reconcile", { kind: "resolve", id, choice, expectedRevision: revision });
    await editor.drafts.refresh();
    panel.close();
    editor.paint("sync-state");
    status(text("syncSaved"));
  } catch (error) {
    if (!(error instanceof Error && error.message === "stale_revision")) throw error;
    const alert = panel.querySelector<HTMLElement>(".dialog-error")!;
    alert.textContent = text("syncChanged");
    alert.append(
      command(text("syncRefresh"), () => {
        panel.close();
        void run(() => openCenter(editor));
      }),
    );
    alert.scrollIntoView?.({ block: "nearest" });
  }
}

/**
 * Open a fresh comparison. Deferral is local to this dialog and never removes a receipt.
 * @param editor - Active workspace.
 */
async function openCenter(editor: Editor): Promise<void> {
  const state = await transfer<SyncState>("reconcile", { kind: "status" });
  if (state.repositoryId !== editor.drafts.data.repositoryId) throw new Error("sync_identity");
  const panel = dialog(text("syncCenter"));
  panel.id = "sync-center";
  summary(panel, state);
  connections(panel, editor, state);
  for (const item of state.conflicts)
    compare(
      panel,
      editor,
      item,
      state.revision,
      (choice) => void run(() => resolve(panel, editor, state.revision, item.id, choice)),
    );
  recent(panel, editor, state.received);
  const details = add(panel, "details");
  add(details, "summary", text("syncDevices"));
  add(details, "p", state.devices.join(" · ") || text("syncUnavailable"));
  add(details, "p", text("syncRepository") + " · " + state.repositoryId);
  add(details, "p", text("syncHistory") + " · " + state.historyId);
}

/** One status timer per window, independent of the currently displayed tab. */
let timer: number | undefined;
/** Pairing can change without a new repository revision. Only the latest read owns the badge. */
let latest = 0;
/** Refresh the active window without retaining a closed editor through a global listener. */
function refocus(): void {
  document.getElementById("sync-state")?.dispatchEvent(new Event("sync-refresh"));
}

/**
 * Wait for two matching local observations before sending any WebDAV changes.
 * @param state - Fresh status from the still-mounted window.
 * @param earlier - Last observed revision on this window.
 * @returns Whether this is a settled explicitly paired upload without blockers.
 */
function ready(state: SyncState, earlier?: number): boolean {
  return (
    state.provider === "webdav" &&
    !state.error &&
    !state.conflicts.length &&
    earlier === state.revision &&
    (state.upload > 0 || state.confirmed === null)
  );
}

/**
 * Drop late notifications for detached screens and stale revisions.
 * @param editor - Current workspace.
 * @param badge - Bound status button.
 * @param earlier - Previous local observation after rendering this screen.
 */
async function update(editor: Editor, badge: HTMLButtonElement, earlier?: number): Promise<void> {
  if (!badge.isConnected) return;
  const reading = ++latest;
  try {
    const state = await transfer<SyncState>("reconcile", { kind: "status" });
    const data = editor.drafts.data;
    if (reading !== latest || !badge.isConnected || data.repositoryId !== state.repositoryId) return;
    const label = state.revision < data.revision ? "syncPending" : delivery(state);
    badge.textContent = text(label);
    badge.dataset.state = label;
    badge.title = [
      text("syncCenter"),
      text(label),
      text("syncUpload") + " " + state.upload,
      text("syncDownload") + " " + (state.download ?? text("syncUnavailable")),
      text("syncConflicts") + " " + state.conflicts.length,
      state.error ? errorMessage(new Error(state.error)) : "",
      dateTime(state.confirmed),
    ]
      .filter(Boolean)
      .join(" · ");
    if (ready(state, earlier) && state.revision === data.revision) settled(editor);
    // A disconnected window can be paired elsewhere. Its observation is never a settled upload.
    const observed = state.provider === "webdav" ? state.revision : undefined;
    window.clearTimeout(timer);
    timer = window.setTimeout(
      () => void update(editor, badge, observed),
      state.provider ? 4000 : 30_000,
    );
  } catch {
    if (reading !== latest || !badge.isConnected) return;
    badge.dataset.state = "syncUnavailable";
    badge.textContent = text("syncUnavailable");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void update(editor, badge), 30_000);
  }
}

/**
 * Mount a single local status affordance for a writable current-format workspace.
 * @param editor - Active workspace.
 */
export function mount(editor: Editor): void {
  window.clearTimeout(timer);
  window.removeEventListener("focus", refocus);
  window.removeEventListener("daymark-sync-changed", refocus);
  const data = editor.drafts.data;
  if (!data.writable || data.schemaVersion !== 5) return;
  /** Open the same center from the file menu and the connection status. */
  const show = (): void => {
    void run(() => openCenter(editor));
  };
  const menu = command(text("syncCenter"), show);
  menu.id = "sync-open";
  element("file-commands").append(menu);
  const badge = command(text("syncCenter"), show);
  badge.id = "sync-state";
  badge.className = "link";
  element("mode").after(badge);
  badge.addEventListener("sync-refresh", () => {
    window.clearTimeout(timer);
    void update(editor, badge);
  });
  window.addEventListener("focus", refocus);
  window.addEventListener("daymark-sync-changed", refocus);
  void update(editor, badge);
}
