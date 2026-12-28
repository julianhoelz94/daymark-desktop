/** @file Review native folder and privacy implications before exposing any readable content. */
import { transfer, type Workspace } from "./bridge";
import { node, button } from "./week-controls";
import { dialog } from "./features";
import { run, status } from "./elements";

/** The folder belongs to the native host, even after the preview has been returned. */
interface Proposal {
  token: string;
  destination: string;
  bytes: number;
  protected: boolean;
  omitted: string[];
  external: number;
}

/** Never treat a cancelled native confirmation as a completed export.
 * @param panel - Current scope review.
 * @param plan - Host-owned single-use ticket.
 */
async function publish(panel: HTMLDialogElement, plan: Proposal) {
  const result = await transfer<{ files: number } | null>("portable", {
    kind: "write",
    token: plan.token,
  });
  panel.onclose = null;
  panel.close();
  if (result) status("Exported " + result.files + " files and a manifest to " + plan.destination);
}

/** Show the native destination before asking the user to confirm the copy.
 * @param panel - Export dialog.
 * @param data - Snapshot used when opening the dialog.
 * @param scope - Stable selection from the local list.
 * @param choose - Native folder picker trigger.
 */
async function planExport(
  panel: HTMLDialogElement,
  data: Workspace,
  scope: HTMLSelectElement,
  choose: HTMLButtonElement,
) {
  const [kind, id] = scope.value.split(":");
  const plan = await transfer<Proposal | null>("portable", {
    kind: "plan",
    scope: { kind, id, revision: data.revision, repositoryId: data.repositoryId },
  });
  if (!plan) return;
  scope.disabled = true;
  choose.remove();
  panel.append(
    node("strong", plan.destination),
    node(
      "p",
      "About " + Math.ceil(plan.bytes / 1024) + " KiB · " + plan.external + " external references",
    ),
    node("p", plan.omitted.join(". ")),
  );
  const note = node("label");
  const consent = node("input");
  consent.type = "checkbox";
  note.append(
    consent,
    plan.protected
      ? "I understand this copy is unencrypted. The original stays encrypted."
      : "Anyone with access to this folder can read the copy.",
  );
  const write = button(
    "Export readable copy",
    () => void run(() => publish(panel, plan)),
    "export-write",
  );
  write.disabled = plan.protected;
  write.className = "primary";
  if (!plan.protected) consent.remove();
  consent.onchange = () => {
    write.disabled = !consent.checked;
  };
  panel.append(note, write);
  panel.onclose = () => void transfer("portable", { kind: "cancel" }).catch(() => undefined);
}

/** Offer the complete saved repository and scoped copies through the same review path.
 * @param data - Current repository snapshot.
 */
export function portable(data: Workspace) {
  const panel = dialog("Export readable files");
  panel.classList.add("portable");
  const scope = node("select");
  scope.setAttribute("aria-label", "Export scope");
  scope.add(new Option("Entire repository", "all:"));
  for (const [kind, rows] of [
    ["topic", data.topics],
    ["meeting", data.meetings],
    ["task", data.tasks],
    ["resource", data.workflows!.resources!.items],
  ] as const) {
    for (const r of rows)
      scope.add(new Option(kind + " · " + r.title + " · " + r.id.slice(0, 8), kind + ":" + r.id));
  }
  const choose = button(
    "Choose folder…",
    () => void run(() => planExport(panel, data, scope, choose)),
    "export-folder",
  );
  panel.append(
    node(
      "p",
      "Saved revision " +
        data.revision +
        " · Markdown, JSON, CSV and original attachments. Unsaved drafts are excluded.",
    ),
    scope,
    choose,
  );
  scope.focus();
}
