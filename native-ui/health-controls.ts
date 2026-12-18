/** @file Shared keyboard controls for explicit review and scoped one-use approvals. */
import { transfer } from "./bridge";
import { command, dialog } from "./features";
import type { Editor } from "./editor";
import { hasDrafts } from "./tabs";
import { text, type Label } from "./labels";
import { run, status } from "./elements";

/** Write data only through text nodes.
 * @param parent - Current panel.
 * @param tag - Static tag.
 * @param value - Untrusted string or translated label.
 * @returns Added element.
 */
export function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  parent.append(node);
  return node;
}

/** Flush the active paragraph and prevent losing inactive edits or images.
 * @param editor - Current workspace.
 * @param action - Serialized operation to resume once clean.
 */
export function clean(editor: Editor, action: () => Promise<void>): void {
  if (editor.saveBeforeNavigation?.(() => clean(editor, action))) return;
  if (hasDrafts(editor)) {
    status(text("healthDrafts"), true);
    return;
  }
  void run(action);
}

/** Scope cancellation to the currently displayed host preview.
 * @param title - Heading key.
 * @returns Active modal with a single exit.
 */
export function panel(title: Label): HTMLDialogElement {
  const host = dialog(text(title));
  host.classList.add("health");
  host.onclose = () => void transfer("health", { kind: "cancel" }).catch(() => undefined);
  return host;
}

/** Retire a consumed proposal without invalidating the next dialog.
 * @param host - Completed modal.
 */
export function done(host: HTMLDialogElement): void {
  host.onclose = null;
  host.close();
}

/** Require a fresh deliberate acknowledgement even after a failed attempt.
 * @param host - Existing review.
 * @param consent - Acknowledgement text.
 * @param title - Commit action.
 * @param apply - One-use request.
 */
export function approval(
  host: HTMLDialogElement,
  consent: Label,
  title: Label,
  apply: () => Promise<void>,
): void {
  const label = add(host, "label", "");
  const box = add(label, "input", "");
  box.type = "checkbox";
  box.id = "health-ack";
  label.append(text(consent));
  const accept = command(
    text(title),
    () =>
      void run(async () => {
        accept.disabled = true;
        box.checked = false;
        box.disabled = true;
        await apply();
      }),
  );
  accept.id = "health-confirm";
  accept.disabled = true;
  box.onchange = () => {
    accept.disabled = !box.checked;
  };
  host.append(accept);
}

/** One host-bound review, independent of any renderer-controlled path. */
export interface Comparison {
  token: string;
  revision: number;
  current: number;
  encrypted: boolean;
  differences: { table: string; added: number; removed: number; changed: number }[];
}

/** Present aggregate changes before selecting any output file.
 * @param prior - Optional list or diagnostic to dismiss.
 * @param change - Verified proposed revision.
 */
export function compare(prior: HTMLDialogElement, change: Comparison): void {
  done(prior);
  const host = panel("healthRestore");
  add(host, "h3", text("healthChanges", { target: change.revision, current: change.current }));
  if (!change.differences.length) add(host, "p", text("healthEqual"));
  for (const row of change.differences) {
    add(host, "p", text("healthChangesRow", { ...row, name: row.table.replaceAll("_", " ") }));
  }
  add(host, "p", text("healthProtect"));
  if (change.encrypted) add(host, "p", text("healthEncrypted"));
  approval(host, "healthApprove", "healthCreate", async () => {
    const output = await transfer<{ revision: number } | null>("health", {
      kind: "recover",
      token: change.token,
      acknowledged: true,
    });
    done(host);
    if (output) status(text("healthCreated", { revision: output.revision }));
  });
}
