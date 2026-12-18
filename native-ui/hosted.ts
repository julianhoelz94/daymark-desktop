/** @file Set up an optional personal service with explicit browser sign-in and device approval. */
import type { Editor } from "./editor";
import { element, status } from "./elements";
import { command, dialog } from "./features";
import { dateTime, errorMessage, text } from "./labels";
import { node } from "./week-controls";
import {
  execute,
  identity,
  syncNow,
  watch,
  type Device,
  type Identity,
  type Report,
} from "./hosted-transfer";
export { hostedLabels } from "./hosted-labels";

/** Controls tied to one reviewed workspace and one open dialog. */
interface Panel {
  editor: Editor;
  host: HTMLDialogElement;
  body: HTMLElement;
}

/** Offer one explicit action, without transferring any secrets through form fields.
 * @param panel - Private setup dialog.
 * @param action - Validated operation.
 * @param label - Visible caption.
 * @returns Named command.
 */
function option(panel: Panel, action: Record<string, unknown>, label: string): HTMLButtonElement {
  return command(label, () => void perform(panel, action));
}

/** Redraw only the open setup panel after a command.
 * @param panel - Bound editor and live dialog.
 * @param action - Explicit sign-in, pairing or device decision.
 */
async function perform(panel: Panel, action: Record<string, unknown>): Promise<void> {
  const { host, body, editor } = panel;
  if (body.inert) return;
  body.inert = true;
  const state = node("p", text(action.kind === "signIn" ? "hostedWaiting" : "hostedWorking"));
  state.setAttribute("role", "status");
  host.append(state);
  try {
    const result = await execute(action, host);
    if (action.kind === "pair" || action.kind === "disconnect")
      window.dispatchEvent(new Event("daymark-sync-changed"));
    const local = await identity();
    if (!host.isConnected) return;
    watch(editor, element("hosted-open"), local);
    draw(panel, local, result);
    if (action.kind === "disconnect") status(text("hostedOut"));
  } catch (error) {
    if (host.isConnected) status(errorMessage(error), true);
  } finally {
    state.remove();
    body.inert = false;
  }
}

/** Show the exact device, last contact and separate approval or revocation confirmation.
 * @param panel - Bound repository.
 * @param device - Redacted registration.
 * @param ours - Local installation identity.
 */
function deviceRow(panel: Panel, device: Device, ours: string): void {
  const labels = {
    active: "hostedActiveDevice",
    pending: "hostedPendingDevice",
    revoked: "hostedRevokedDevice",
  } as const;
  const row = node("section", "", "hosted-device");
  row.append(
    node("strong", text(labels[device.state])),
    node("p", device.device),
    node("small", text("hostedSeen", { time: dateTime(Date.parse(device.seen)) })),
  );
  panel.body.append(row);
  if (device.device === ours || device.state === "revoked") return;
  for (const kind of device.state === "pending" ? ["approve", "revoke"] : ["revoke"]) {
    const confirm = node("details");
    confirm.append(node("summary", text(kind === "approve" ? "hostedApprove" : "hostedRevoke")));
    if (kind === "revoke") confirm.append(node("p", text("hostedRevokeHint")));
    confirm.append(
      option(panel, { kind, target: device.device }, text("hostedConfirm", { device: device.device })),
    );
    row.append(confirm);
  }
}

/** Authorize a specific service through the native system browser.
 * @param panel - Bound dialog.
 * @param local - Local repository and device identities.
 */
function login(panel: Panel, local: Identity): void {
  const site = node("input");
  site.id = "hosted-site";
  site.type = "url";
  site.placeholder = "https://sync.example";
  site.value = local.origin ?? "";
  const caption = node("label", text("hostedSite"));
  caption.htmlFor = site.id;
  const consent = node("input");
  consent.type = "checkbox";
  consent.id = "hosted-consent";
  const trust = node("label");
  trust.append(consent, text("hostedOptIn"));
  const sign = command(
    text("hostedSignIn"),
    () =>
      void perform(panel, {
        kind: "signIn",
        origin: site.value,
        consent: consent.checked,
        expectedRevision: panel.editor.drafts.data.revision,
      }),
  );
  sign.id = "hosted-sign-in";
  sign.disabled = true;
  consent.onchange = () => {
    sign.disabled = !consent.checked;
  };
  panel.body.append(caption, site, trust, sign);
}

/** Keep account sign-in, device pairing and local disconnection separate.
 * @param panel - Active modal.
 * @param local - Verified local state.
 * @param result - Optional server acknowledgement.
 */
function draw(panel: Panel, local: Identity, result: Report = {}): void {
  const { editor, host, body } = panel;
  const { device, repository } = local;
  body.replaceChildren(
    node("p", text("hostedHelp")),
    node("p", text("hostedScope", { repository })),
    node("p", text("hostedDevice", { device })),
    node("p", text(local.ready ? "hostedReady" : "hostedKeys")),
  );
  if (local.origin) body.append(node("strong", text("hostedOrigin", { site: local.origin })));
  if (local.ready) login(panel, local);
  if (result.pending) body.append(node("p", text("hostedPending")));
  if (local.origin && local.ready && !local.active) {
    const pair = option(
      panel,
      { kind: "pair", repository, device, expectedRevision: editor.drafts.data.revision },
      text("hostedPair"),
    );
    pair.id = "hosted-pair";
    body.append(pair);
  }
  if (local.active && local.origin && local.ready) {
    body.append(
      node("p", text("hostedActive")),
      command(text("hostedSync"), () => {
        host.close();
        syncNow(editor);
      }),
      option(panel, { kind: "devices" }, text("hostedDevices")),
    );
  }
  if (local.origin || local.active)
    body.append(option(panel, { kind: "disconnect" }, text("hostedSignOut")));
  for (const item of result.devices ?? []) deviceRow(panel, item, device);
}

/** Open local settings without making a network request.
 * @param editor - Active repository.
 */
export function openHosted(editor: Editor): void {
  const host = dialog(text("hostedTitle"));
  host.id = "hosted-dialog";
  const body = node("div");
  host.append(body);
  void identity()
    .then((info) => {
      draw({ editor, host, body }, info);
      body.querySelector("input")?.focus();
    })
    .catch((error) => status(errorMessage(error), true));
}

/** Keep manual controls available from the sync center.
 * @param editor - Active repository.
 * @param action - User choice.
 */
export function hostedAction(editor: Editor, action: "pair" | "sync" | "disconnect"): void {
  if (action === "sync") syncNow(editor);
  else if (action === "disconnect") {
    void execute({ kind: "disconnect" })
      .then(() => {
        editor.paint();
        status(text("hostedOut"));
      })
      .catch((error) => status(errorMessage(error), true));
  } else openHosted(editor);
}

/** Mount a file-menu command and check only the local consent record on startup.
 * @param editor - Active native binding.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (!data.writable || data.schemaVersion !== 4 || !data.tabsEnabled || data.protected === undefined)
    return;
  const root = command(text("hostedTitle"), () => openHosted(editor));
  root.id = "hosted-open";
  element("file-commands").append(root);
  if (!data.hasKeys) return;
  void identity()
    .then((local) => {
      if (root.isConnected) watch(editor, root, local);
    })
    .catch(() => {});
}
