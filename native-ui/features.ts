/** @file Shared keyboard commands and revision-aware workflow editors. */
import { send, type Workflows } from "./bridge";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { text } from "./labels";
import { icon } from "./symbol";

/** Create a named command outside form submission.
 * @param title - Accessible name.
 * @param action - Activation handler.
 * @returns Detached button.
 */
export function command(title: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = title;
  button.onclick = action;
  return button;
}

/** Add a compact command to the navigation rail.
 * @param id - Stable keyboard destination.
 * @param title - Localized action.
 * @param path - Local 24-unit icon.
 * @param action - Activation handler.
 * @returns Mounted control.
 */
export function toolbar(id: string, title: string, path: string, action: () => void): HTMLButtonElement {
  const button = command(title, action);
  button.id = id;
  icon(button, path);
  element("feature-tools").append(button);
  return button;
}

/** Open a modal owned by this workspace, with keyboard dismissal and focus return.
 * @param title - Dialog name.
 * @returns Active content host.
 */
export function dialog(title: string): HTMLDialogElement {
  const node = document.createElement("dialog");
  node.className = "feature-dialog";
  node.setAttribute("aria-label", title);
  const heading = document.createElement("h2");
  heading.textContent = title;
  const close = command(text("close"), () => node.close());
  icon(close, "M6 6l12 12M6 18L18 6");
  heading.append(close);
  const error = document.createElement("div");
  error.className = "dialog-error";
  error.setAttribute("role", "alert");
  node.append(heading, error);
  document.querySelector("main")!.append(node);
  node.addEventListener("close", () => node.remove(), { once: true });
  if (typeof node.showModal === "function") node.showModal();
  else {
    node.open = true;
    node.close = () => node.remove();
  }
  return node;
}

/** Apply an explicit edit to the reviewed revision only.
 * @param editor - Active document.
 * @param feature - Workflow namespace.
 * @param edit - Validated by the owner at commit time.
 * @param focus - Return focus after a successful write.
 */
export function save(editor: Editor, feature: keyof Workflows, edit: object, focus?: string): void {
  void run(async () => {
    try {
      await editor.drafts.commit({ kind: "workflow", feature, edit });
      editor.paint(focus);
      status(text("saved"));
    } catch (error) {
      if (!(error instanceof Error && error.message === "stale_revision")) throw error;
      await editor.drafts.refresh();
      editor.paint();
      status(text("outdatedView"), true);
    }
  });
}

/** Read one history page without creating a mutation or a receipt.
 * @param editor - Window owning the current revision.
 * @param query - Bounded selection.
 * @returns The owner's reviewed records.
 */
export async function inspectTimeline(editor: Editor, query: object): Promise<unknown> {
  return send({
    kind: "execute",
    command: {
      version: 1,
      kind: "timelineReview",
      expectedRevision: editor.drafts.data.revision,
      query,
    },
  });
}
