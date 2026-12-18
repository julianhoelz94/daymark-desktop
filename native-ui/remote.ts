/** @file Device-only, opt-in remote transfers. Nothing is polled on workspace mount. */
import { transfer } from "./bridge";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { command, dialog } from "./features";
import { errorMessage, text } from "./labels";
import { node } from "./week-controls";
import { providerPanel, type Report } from "./remote-controls";
export { remoteLabels } from "./remote-labels";

/** Open backup settings independently of live sync.
 * @param editor - Bound repository and visible revision.
 */
export function openRemote(editor: Editor): void {
  const modal = dialog(text("remoteOpen"));
  modal.classList.add("remote");
  const content = node("div");
  const revision = editor.drafts.data.revision;
  modal.append(content);
  let timer: number | undefined;
  let version = 0;

  /** Keep in-progress input in the other provider intact during polling.
   * @param background - Replace only providers that were busy during the last update.
   */
  async function refresh(background: boolean): Promise<void> {
    window.clearTimeout(timer);
    const current = ++version;
    const data = await transfer<Report>("remote", { kind: "status" });
    if (!modal.isConnected || current !== version) return;
    if (!background) {
      content.replaceChildren(
        node("p", text("remoteProtection", { size: Math.ceil(data.bytes / 1024) })),
      );
      if (!data.keys) content.append(node("p", text("remoteNoKeys"), "remote-hint"));
    }
    for (const provider of ["dav", "drive"] as const) {
      const old = content.querySelector<HTMLElement>('[data-provider="' + provider + '"]');
      const busy = data.busy.includes(provider);
      if (old && old.hasAttribute("aria-busy") === busy) continue;
      const panel = providerPanel(data, provider, submit);
      if (busy) panel.setAttribute("aria-busy", "true");
      if (old) old.replaceWith(panel);
      else content.append(panel);
    }
    if (data.busy.length)
      timer = window.setTimeout(
        () => void refresh(true).catch((error) => status(errorMessage(error), true)),
        450,
      );
  }

  /** Serialize explicit actions only. Native workers do not hold the user interface.
   * @param payload - One scoped request with no file paths or passwords.
   */
  function submit(payload: object): void {
    void run(async () => {
      await transfer("remote", { ...payload, revision });
      status("");
      await refresh(false);
    });
  }
  modal.addEventListener("close", () => window.clearTimeout(timer), { once: true });
  void refresh(false).catch((error) => status(errorMessage(error), true));
}

/** Attach only to an editable schema 4 file.
 * @param editor - Active workspace.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (!data.writable || data.schemaVersion !== 4) return;
  const button = command(text("remoteOpen"), () => openRemote(editor));
  button.id = "remote-open";
  element("file-commands").append(button);
}
