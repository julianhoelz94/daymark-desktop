/** @file Bind reviewed consent and asynchronous delivery to the same repository window. */
import { transfer } from "./bridge";
import type { Editor } from "./editor";
import { busy, run, status } from "./elements";
import { command, dialog } from "./features";
import { hostedAction, openHosted } from "./hosted";
import { errorMessage, text } from "./labels";
import { openRemote } from "./remote";
import { hasDrafts } from "./tabs";
import { node } from "./week-controls";

/** Local proof of the encrypted history and verified destination. */
interface Review {
  repository: string;
  history: string;
  destination: string;
  size: number;
  review: string;
}

/** Present the actual native consent token after reading the local settings.
 * @param editor - Current file.
 */
async function review(editor: Editor): Promise<void> {
  let check: Review;
  try {
    check = await transfer<Review>("connect", { kind: "review" });
  } catch (error) {
    if (error instanceof Error && ["remote_missing", "remote_weak"].includes(error.message))
      openRemote(editor);
    throw error;
  }
  const panel = dialog(text("connectTitle"));
  panel.classList.add("connect-review");
  panel.append(node("p", text("connectConsent")));
  const list = node("dl");
  for (const [label, value] of [
    ["syncRepository", check.repository],
    ["syncHistory", check.history],
    ["connectTarget", check.destination],
    ["connectSize", check.size.toLocaleString() + " B"],
  ] as const)
    list.append(node("dt", text(label)), node("dd", value));
  panel.append(
    list,
    node("p", text("connectCost")),
    command(
      text("connectEnable"),
      () =>
        void run(async () => {
          await transfer("connect", { kind: "pair", review: check.review });
          panel.close();
          editor.paint();
          status(text("connectDone"));
        }),
    ),
  );
}

const running = new WeakSet<Editor>();

/** One native job ID protects replacement windows and later transfers from stale polling. */
interface Delivery {
  done: boolean;
  job: string;
}

/** Poll across local repaints. Tabs apply received revisions with their existing draft guards.
 * @param editor - Connected repository.
 * @param manual - Whether to show progress and errors in the live region.
 */
async function exchange(editor: Editor, manual: boolean): Promise<void> {
  if (running.has(editor)) return;
  running.add(editor);
  /** Only report results while the same file is visible.
   * @returns Whether this editor still shows the connected repository.
   */
  const current = (): boolean =>
    document.getElementById("file-name")?.dataset.id === editor.drafts.data.repositoryId;
  try {
    if (manual) status(text("connectWorking"));
    let progress = await transfer<Delivery>("connect", { kind: "sync" });
    while (!progress.done) {
      await new Promise((resolve) => window.setTimeout(resolve, 150));
      progress = await transfer("connect", { kind: "poll", job: progress.job });
    }
    if (manual && current()) status(text("connectChecked"));
  } catch (error) {
    if (manual && current()) status(errorMessage(error), true);
  } finally {
    running.delete(editor);
  }
}

/** Batch settled changes for an explicitly connected destination only.
 * @param editor - Current repository.
 */
export function settled(editor: Editor): void {
  if (!busy() && !hasDrafts(editor)) void exchange(editor, false);
}

/** Send provider-specific commands from the common sync center.
 * @param editor - Active workspace.
 * @param provider - Method chosen explicitly.
 * @param action - Current user intent.
 */
export function connect(
  editor: Editor,
  provider: "hosted" | "webdav",
  action: "pair" | "sync" | "disconnect" | "settings",
): void {
  if (provider === "hosted") {
    if (action === "settings") openHosted(editor);
    else hostedAction(editor, action);
  } else if (action === "settings") openRemote(editor);
  else if (action === "sync") void exchange(editor, true);
  else if (action === "pair") void run(() => review(editor));
  else
    void run(async () => {
      await transfer("connect", { kind: "disconnect" });
      editor.paint();
      status(text("connectStopped"));
    });
}
