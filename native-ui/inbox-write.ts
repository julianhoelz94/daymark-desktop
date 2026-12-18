/** @file Bind an Inbox modal to the file seen at invocation, including ambiguous native retries. */
import { send, type Workspace } from "./bridge";
import { rememberFocus } from "./command-focus";
import { mutationId } from "./drafts";
import type { Editor } from "./editor";
import { busy, run, status } from "./elements";
import { dialog } from "./features";
import { errorMessage, text } from "./labels";
import { node } from "./week-controls";

/** Record kinds that can be displayed beside the original thought. */
export type Target = "meeting" | "task" | "resource";
/** The original idea and its stable source survive filing, trash and a checked undo. */
export interface Idea {
  id: string;
  body: string;
  createdMs: number;
  originKind: Target | null;
  originId: string | null;
  filedKind: Target | null;
  filedId: string | null;
}
declare module "./bridge" {
  /** Added only on hosts that can round-trip Inbox entries. */
  interface Workflows {
    inbox?: { items: Idea[] };
  }
}

/** The user's operation, before attaching a trusted local repository identity. */
type Edit =
  | { kind: "capture"; body: string; originKind?: Target; originId?: string }
  | { kind: "file"; as: "note" | "resource" | "task" | "follow"; id: string; topicId: string }
  | { kind: "undo"; revision: number };

/** Exact command identity for an interrupted reply. */
interface Attempt {
  signature: string;
  mutationId: string;
  expectedRevision: number;
}

/** One active Inbox or capture dialog. A draft belongs to its existing tab throughout. */
export class InboxSession {
  readonly host: HTMLDialogElement;
  private repository: string;
  private file: string;
  private changed = false;
  private receipt?: Attempt;
  private revision: number;

  /** Remember the initiating cursor before showing the visible destination.
   * @param editor - Active, host-bound window.
   * @param capture - Start with a blank idea instead of the filing list.
   */
  constructor(
    readonly editor: Editor,
    capture: boolean,
  ) {
    const { repositoryId, fileName, revision } = editor.drafts.data;
    this.repository = repositoryId;
    this.file = fileName;
    this.revision = revision;
    const restore = rememberFocus();
    const screen = document.querySelector("main")!;
    const host = dialog(text(capture ? "inboxCapture" : "inboxTitle"));
    this.host = host;
    host.id = capture ? "capture-dialog" : "inbox-dialog";
    host.classList.add("inbox-panel");
    const target = node("div", "", "inbox-target");
    target.id = "inbox-target";
    target.append(
      node("strong", text("inboxTarget", { file: fileName })),
      node("small", text("inboxRepository", { id: repositoryId })),
    );
    host.append(target);
    // Native close events arrive in a later task. Remove this panel and restore its cursor
    // synchronously, before another shortcut can create controls with the same IDs.
    const dismiss = host.close.bind(host);
    host.close = () => {
      if (!host.isConnected || busy()) return;
      dismiss();
      host.remove();
      if (
        !screen.isConnected ||
        !this.bound(editor.drafts.data) ||
        document.querySelector("dialog[open]")
      )
        return;
      if (this.changed) editor.paint();
      restore(this.changed);
      if (capture && this.saved) status(text("inboxCaptured", { file: fileName }));
    };
    host.oncancel = (event) => {
      event.preventDefault();
      host.close();
    };
    host.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      host.close();
    });
  }
  private saved = false;

  /** Require the same file and logical repository before accepting a new snapshot.
   * @param data - Live or returned workspace.
   * @returns Whether this is the reviewed destination.
   */
  private bound(data: Workspace): boolean {
    return data.repositoryId === this.repository && data.fileName === this.file;
  }

  /** Reject a detached window or a reopened copy before the first byte leaves the dialog. */
  private check(): void {
    const { data } = this.editor.drafts;
    const visible = document.getElementById("file-name")?.dataset.id;
    if (!this.host.isConnected || !this.bound(data) || visible !== this.repository)
      throw Error("inboxSwitched");
    if (!data.writable || !data.workflows?.inbox) throw Error("inboxClosed");
  }

  /** Replace only the matching committed snapshot. Retain the tab's draft map and selection.
   * @param next - Fresh trusted projection.
   */
  private adopt(next: Workspace): void {
    this.check();
    if (!this.bound(next) || !next.workflows?.inbox) throw Error("inboxSwitched");
    this.editor.drafts.data = next;
    this.revision = next.revision;
    this.changed = true;
  }

  /** Submit the same mutation ID for an unchanged retry. Replays return the original snapshot.
   * @param edit - One capture, file or checked undo.
   * @returns The original committed revision.
   */
  private async write(edit: Edit): Promise<number> {
    this.check();
    const signature = JSON.stringify(edit);
    const retry = this.receipt;
    if (retry && retry.signature !== signature) throw Error("inboxRetry");
    this.receipt ??= { signature, mutationId: mutationId(), expectedRevision: this.revision };
    const { mutationId: id, expectedRevision } = this.receipt;
    const command = {
      kind: "workflow",
      version: 1,
      feature: edit.kind === "undo" ? "timeline" : "inbox",
      expectedRevision,
      mutationId: id,
      edit: { ...edit, repositoryId: this.repository },
    };
    const result = await send({ kind: "execute", command });
    if (!this.bound(result)) throw Error("inboxSwitched");
    const latest = retry
      ? await send({ kind: "execute", command: { kind: "read", version: 1 } })
      : result;
    this.adopt(latest);
    status("");
    this.saved = true;
    this.receipt = undefined;
    return result.revision;
  }

  /** A stale command was definitively rejected. Show the newer snapshot before another attempt.
   * @param reason - Stable host failure.
   * @returns Whether filing options need a redraw.
   */
  private async failed(reason: unknown): Promise<boolean> {
    const code = reason instanceof Error ? reason.message : "";
    if (code === "stale_revision") {
      this.check();
      this.adopt(await send({ kind: "execute", command: { kind: "read", version: 1 } }));
      this.receipt = undefined;
      status(text("inboxStale"), true);
      return true;
    }
    if (["invalid_request", "out_of_scope", "read_only", "timeline_conflict"].includes(code))
      this.receipt = undefined;
    const message = code === "different_repository" ? text("inboxSwitched") : errorMessage(reason);
    const interrupted = this.receipt && (code === "host_unavailable" || code === "storage_error");
    status(interrupted ? message + " " + text("inboxRetry") : message, true);
    return false;
  }

  /** Keep the dialog and all content alive after failure. Focus only after the command lock releases.
   * @param edit - Explicit operation and selected IDs.
   * @param done - UI continuation after acknowledgement, or a stale refresh without a revision.
   */
  async commit(edit: Edit, done: (revision?: number) => void): Promise<void> {
    if (busy() || !this.host.isConnected) return;
    let revision: number | undefined;
    let refreshed = false;
    await run(async () => {
      this.host.inert = true;
      this.host.setAttribute("aria-busy", "true");
      try {
        revision = await this.write(edit);
      } catch (error) {
        if (this.host.isConnected) refreshed = await this.failed(error);
      } finally {
        this.host.inert = false;
        this.host.removeAttribute("aria-busy");
      }
    });
    if (this.host.isConnected && (revision !== undefined || refreshed)) done(revision);
  }
}
