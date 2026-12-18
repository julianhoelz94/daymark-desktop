/** @file Run a single asynchronous transfer per local editor without pausing local saves. */
import { transfer } from "./bridge";
import type { Editor } from "./editor";
import { busy, status } from "./elements";
import { errorMessage, text } from "./labels";
import { hasDrafts } from "./tabs";

/** The public portion of a registered device. */
export interface Device {
  device: string;
  state: "pending" | "active" | "revoked";
  seen: string;
}

/** Redacted worker results. The native host alone receives browser authorization links. */
export interface Report {
  busy?: boolean;
  job?: string;
  active?: boolean;
  pending?: boolean;
  devices?: Device[];
  more?: boolean;
  received?: number;
}

/** Current local identity. An absent origin means there is no authorized network session. */
export interface Identity {
  repository: string;
  device: string;
  origin: string | null;
  active: boolean;
  ready: boolean;
}

const running = new WeakSet<Editor>();
const timers = new WeakMap<Editor, number>();

/** Query local state without any provider request.
 * @returns Explicit consent and local binding for the active editor.
 */
export function identity(): Promise<Identity> {
  return transfer<Identity>("hosted", { kind: "status" });
}

/** Wait outside the editor's command lock. A modal dismissal cancels pending requests.
 * @param action - Public command fields only.
 * @param panel - Optional modal controlling the action.
 * @returns Final reply from the native worker.
 */
export async function execute(action: object, panel?: HTMLElement): Promise<Report> {
  let reply = await transfer<Report>("hosted", action);
  while (reply.busy) {
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    try {
      if (panel && !panel.isConnected) throw Error("hosted_cancelled");
      reply = await transfer<Report>("hosted", { kind: "poll", job: reply.job });
    } catch (error) {
      // A refused browser handoff can leave the pending listener alive.
      await transfer("hosted", { kind: "cancel", job: reply.job }).catch(() => undefined);
      throw error;
    }
  }
  return reply;
}

/** Defer background delivery while a user is typing or a new dialog owns this window.
 * @param editor - Current repository.
 * @returns Whether background work should wait.
 */
function editing(editor: Editor): boolean {
  return (
    busy() ||
    hasDrafts(editor) ||
    document.hidden ||
    !!document.querySelector("dialog[open],:is(input,textarea,[contenteditable]):focus")
  );
}

/** Refresh the working copy only if an edit did not begin during delivery.
 * @param editor - Mounted repository.
 */
async function showReceived(editor: Editor): Promise<void> {
  if (editing(editor)) return;
  await editor.drafts.refresh();
  editor.paint();
}

/** Pull, reconcile and acknowledge. Each poll completes at most one checked transaction.
 * @param editor - Active workspace.
 * @param manual - Provide foreground feedback.
 */
export async function synchronize(editor: Editor, manual: boolean): Promise<void> {
  if (running.has(editor)) return;
  if (hasDrafts(editor)) {
    if (manual) status(text("hostedDrafts"), true);
    return;
  }
  running.add(editor);
  try {
    if (manual) status(text("hostedWorking"));
    const root = document.querySelector("main");
    let changed = false;
    let more = true;
    for (let page = 0; page < 64 && more; page++) {
      const outcome = await execute({ kind: "sync" });
      if (root && !root.isConnected) return;
      changed ||= !!outcome.received;
      more = !!outcome.more;
    }
    if (changed) await showReceived(editor);
    if (manual) status(text(more ? "hostedWorking" : "hostedChecked"));
  } finally {
    running.delete(editor);
    if (manual) window.dispatchEvent(new Event("daymark-sync-changed"));
  }
}

/** Schedule opted-in work only. Retire a detached binding instead of affecting the next file.
 * @param editor - Current editor.
 * @param root - This binding's command.
 * @param delay - Interval before next check.
 */
function schedule(editor: Editor, root: HTMLElement, delay: number): void {
  window.clearTimeout(timers.get(editor));
  const timer = window.setTimeout(async () => {
    if (!root.isConnected) return;
    let next = 1200;
    try {
      if (!editing(editor)) await synchronize(editor, false);
    } catch (error) {
      if (error instanceof Error && ["hosted_offline", "hosted_busy"].includes(error.message))
        next = 10000;
      else return;
    }
    if (root.isConnected) schedule(editor, root, next);
  }, delay);
  timers.set(editor, timer);
}

/** Schedule delivery only when this file was explicitly paired and its key is available.
 * @param editor - Current workspace.
 * @param root - A mounted command within it.
 * @param local - Confirmed local session.
 */
export function watch(editor: Editor, root: HTMLElement, local: Identity): void {
  window.clearTimeout(timers.get(editor));
  if (
    local.active &&
    local.ready &&
    local.origin &&
    local.repository === editor.drafts.data.repositoryId
  )
    schedule(editor, root, 1200);
}

/** Recheck local authorization when opening a workspace or returning from a preview.
 * @param editor - The original workspace, including its drafts.
 * @param root - Its existing hosted settings command.
 */
export function resume(editor: Editor, root: HTMLElement): void {
  window.clearTimeout(timers.get(editor));
  void identity()
    .then((local) => {
      if (root.isConnected) watch(editor, root, local);
    })
    .catch(() => {});
}

/** Start the manual check and report only localized errors.
 * @param editor - Editor selected in the sync center.
 */
export function syncNow(editor: Editor): void {
  void synchronize(editor, true).catch((error) => status(errorMessage(error), true));
}
