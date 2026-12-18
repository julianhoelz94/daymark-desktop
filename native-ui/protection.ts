/** @file Choose offline protection without exposing native paths or any secret to the renderer. */
import { transfer, type Workspace } from "./bridge";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { command, dialog } from "./features";
import { text, errorMessage } from "./labels";
import { hasDrafts } from "./tabs";
import { node } from "./week-controls";
export { protectionLabels } from "./protection-labels";

declare module "./bridge" {
  /** Local protection flags contain no identifying key data. */
  interface Workspace {
    protected?: boolean;
    hasKeys?: boolean;
  }
}

/** Main actions and their corresponding explanation. */
const choices = {
  create: ["protectedCreate", "protectedSave"],
  open: ["protectedOpen", "protectedChoose"],
  prepare: ["protectedPrepare", "protectedPrepareHint"],
  load: ["protectedLoad", "protectedLoadHint"],
  rotate: ["protectedRotate", "protectedRotateHint"],
  convert: ["protectedConvert", "protectedConvertHint"],
} as const;
/** Each flow is completed by explicit operating system file selections. */
type Action = keyof typeof choices;
/** Key choice without any key bytes. */
type Method = "normal" | "recovery" | "phrase";
/** Trigger one operation for the reviewed workspace. */
interface Entry {
  action: Action;
  expectedRevision?: number;
  bind: (workspace: Workspace) => void;
}

/**
 * Choose the order of native dialogs. The user can recover independently of a lost passphrase.
 * @param action - Selected protection flow.
 * @param method - Credential route.
 * @returns Non-secret host commands following the initial file or revision choice.
 */
function selections(action: Action, method: Method): object[] {
  const sequence: object[] = [];
  if (action === "convert") return sequence;
  if (method === "phrase") sequence.push({ kind: "passphrase" });
  if (action === "open" || action === "load")
    sequence.push({ kind: "unlock", recovery: method === "recovery" });
  else {
    const rotation = action === "rotate";
    sequence.push({ kind: "key", rotation }, { kind: "recovery", rotation });
  }
  return sequence;
}

/**
 * Stop at the first cancellation. The native owner closes its flow after any failure.
 * @param entry - Requested operation and optional current revision.
 * @param method - User-selected unlock method.
 * @returns A verified workspace or the export acknowledgement, or null on cancellation.
 */
async function perform(entry: Entry, method: Method): Promise<Workspace | { location: string } | null> {
  const steps = [
    { kind: entry.action, expectedRevision: entry.expectedRevision },
    ...selections(entry.action, method),
  ];
  let result: Workspace | { location: string } | null = null;
  for (const step of steps) {
    result = await transfer("protection", step);
    if (!result) return null;
  }
  return result;
}

/**
 * Explain a password-protected normal key without collecting its password.
 * @param host - Modal containing the reviewed operation.
 * @param action - Which selections are available.
 * @returns The user's current method.
 */
function methodPicker(host: HTMLDialogElement, action: Action): HTMLSelectElement {
  const method = node("select");
  method.id = "protection-method";
  method.add(new Option(text("protectedNormal"), "normal"));
  method.add(new Option(text("protectedPhrase"), "phrase"));
  if (action === "open" || action === "load")
    method.add(new Option(text("protectedRecovery"), "recovery"));
  const label = node("label", text("protectedMethod"));
  label.append(method);
  const details = node("p", text("protectedPhraseHint"));
  details.hidden = true;
  method.onchange = () => {
    details.hidden = method.value !== "phrase";
  };
  if (action !== "convert") host.append(label, details);
  return method;
}

/**
 * Confirm a single action. Native errors keep the explanation and choices available.
 * @param entry - Reviewed action, revision and successful binding callback.
 */
function explain(entry: Entry): void {
  const [name, info] = choices[entry.action];
  const host = dialog(text(name));
  host.classList.add("protection-panel");
  if (entry.action === "create") host.append(node("p", text("protectedScope")));
  host.append(node("p", text(info)));
  const method = methodPicker(host, entry.action);
  if (["create", "prepare", "rotate"].includes(entry.action))
    host.append(node("p", text("protectedWarning"), "protection-warning"));
  const issue = host.querySelector<HTMLElement>(".dialog-error")!;
  const next = command(
    text("protectedProceed"),
    () =>
      void run(async () => {
        issue.textContent = "";
        try {
          const result = await perform(entry, method.value as Method);
          if (!result) {
            issue.textContent = text("protectedCancelled");
            return;
          }
          host.close();
          if ("location" in result) status(text("protectedCopied"));
          else entry.bind(result);
        } catch (error) {
          issue.textContent = errorMessage(error);
        }
      }),
  );
  next.id = "protection-submit";
  next.className = "primary";
  host.append(next);
  next.focus();
}

/**
 * Leave readable creation available alongside account-free protected files.
 * @param bind - Mount a host-verified workspace only after successful unlock.
 */
export function protectionPicker(bind: (workspace: Workspace) => void): void {
  const row = node("div", "", "picker-extra protection-picker");
  for (const action of ["create", "open"] as const) {
    const button = command(text(choices[action][0]), () => explain({ action, bind }));
    button.id = "protected-" + action;
    row.append(button);
  }
  element("restore").after(row);
}

/**
 * Review local and transfer protection separately and never save a draft as a side effect.
 * @param editor - Current host-bound editor.
 */
function manage(editor: Editor): void {
  if (hasDrafts(editor)) {
    status(text("protectedDrafts"), true);
    return;
  }
  const data = editor.drafts.data;
  const host = dialog(text("protectedManage"));
  host.classList.add("protection-panel");
  host.append(node("p", text(data.protected ? "protectedCurrent" : "protectedReadable")));
  if (!data.protected)
    host.append(node("p", text(data.hasKeys ? "protectedReady" : "protectedWaiting")));
  const options: Action[] = data.protected ? ["rotate"] : ["prepare", "load"];
  if (!data.protected && data.hasKeys) options.push("convert");
  for (const action of options) {
    const button = command(text(choices[action][0]), () => {
      host.close();
      explain({
        action,
        expectedRevision: data.revision,
        bind: (workspace) => {
          editor.drafts.data = workspace;
          editor.paint();
          status(text("protectedDone"));
        },
      });
    });
    button.id = "protection-" + action;
    host.append(button);
  }
}

/**
 * Add file-specific management to the existing file menu only.
 * @param editor - Current document.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (!data.writable || data.schemaVersion !== 4 || data.protected === undefined) return;
  const button = command(text("protectedManage"), () => manage(editor));
  button.id = "protection-manage";
  element("file-commands").append(button);
}
