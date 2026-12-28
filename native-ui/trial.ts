/** @file Session-only Developer reveal and one-use consent for local trial copies. */
import { measure } from "./measure";
import { inspect } from "./inspector";
import { inPlace } from "./health-batch";
import { send, type Workspace } from "./bridge";
import { dateField, isoDay } from "./date-field";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { calendarDay, text, type Label } from "./labels";
import { hasDrafts } from "./tabs";

/** A host-bound, read-only proposal with no renderer-selectable destination. */
export interface TrialPreview {
  token: string;
  seed: string;
  anchor: string;
  version: number;
  source: string;
  target: string;
  backup: string;
  counts: Record<string, number>;
}

/** Replacing the screen is safe only after the new owner has been adopted by the host. */
type Open = (data: Workspace) => void;

let activations = 0;
const names: Record<string, Label> = {
  topic: "topicTable",
  meeting: "meetings",
  point: "pointTable",
  reply: "replyTable",
  task: "actions",
  occurrence: "occurrenceTable",
  planned_day: "planned_day",
  meeting_task: "meeting_task",
  resource: "resource",
  task_resource: "task_resource",
};

/**
 * Format the replay values without allowing path or record text to become markup.
 * @param data - Reviewed proposal or persisted batch.
 * @returns Localized recipe with the same calendar convention as the editor.
 */
function recipe(data: Pick<TrialPreview, "version" | "anchor" | "seed">): string {
  return text("trialReceipt", { version: data.version, day: calendarDay(data.anchor), seed: data.seed });
}

/**
 * Use the device's calendar day even near midnight or a daylight saving transition.
 * @returns ISO day for the fresh proposal.
 */
function today(): string {
  const local = new Date();
  return [local.getFullYear(), local.getMonth() + 1, local.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

/**
 * Append one text-only item.
 * @param parent - Current trial details or dialog.
 * @param tag - Trusted HTML element name.
 * @param value - Plain text or an empty container.
 * @returns Newly inserted element.
 */
function item<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, value = "") {
  const node = document.createElement(tag);
  node.textContent = value;
  parent.append(node);
  return node;
}

/**
 * Keep trial buttons independent from the current edit form.
 * @param parent - Active panel.
 * @param id - Stable control ID.
 * @param key - Action name.
 * @param activate - Single click or keyboard activation.
 * @returns Installed control.
 */
function button(parent: HTMLElement, id: string, key: Label, activate: () => void) {
  const node = item(parent, "button", text(key));
  node.type = "button";
  node.id = id;
  node.onclick = activate;
  return node;
}

/**
 * Show a modal with an explicit keyboard-safe exit and remove it after either choice.
 * @param title - Localized question or warning.
 * @param proposal - Present only before generation.
 * @returns Dialog and its action container.
 */
function prompt(title: Label, proposal?: TrialPreview) {
  const dialog = item(element("trials"), "dialog");
  dialog.setAttribute("aria-labelledby", "trial-heading");
  item(dialog, "h2", text(title)).id = "trial-heading";
  if (proposal) details(dialog, proposal);
  const controls = item(dialog, "footer");
  /** Drop all host authority and restore ordinary keyboard entry. */
  function cancel(): void {
    dialog.remove();
    if (proposal)
      void run(async () => {
        await send({ kind: "trialCancel" });
      });
  }
  dialog.oncancel = (event) => {
    event.preventDefault();
    cancel();
  };
  const exit = button(controls, "trial-cancel", proposal ? "cancel" : "trialStay", cancel);
  exit.autofocus = true;
  dialog.showModal();
  exit.focus();
  return { dialog, controls };
}

/**
 * Show the exact host paths and generated counts before requesting any write.
 * @param dialog - Isolated review panel.
 * @param preview - Frozen host proposal.
 */
function details(dialog: HTMLDialogElement, preview: TrialPreview): void {
  item(dialog, "p", text("trialIsolation"));
  const locations = item(dialog, "dl");
  for (const [key, path] of [
    ["trialOriginal", preview.source],
    ["trialDestination", preview.target],
    ["trialBackup", preview.backup],
  ] as const) {
    item(locations, "dt", text(key));
    item(locations, "dd", path);
  }
  item(dialog, "p", recipe(preview)).id = "trial-recipe";
  item(dialog, "strong", text("trialCounts"));
  item(
    dialog,
    "p",
    Object.entries(preview.counts)
      .map(([name, n]) => text(names[name]!) + " " + n)
      .join(" · "),
  );
  item(dialog, "p", text("trialRevert"));
}

/**
 * Require a new unchecked acknowledgement for every preview, including retries.
 * @param preview - One-use proposal returned by the host.
 * @param open - Switch to the independently verified copy.
 */
function review(preview: TrialPreview, open: Open): void {
  const { dialog, controls } = prompt("trialWarning", preview);
  const consent = document.createElement("label");
  const check = item(consent, "input");
  check.type = "checkbox";
  check.id = "trial-ack";
  consent.append(text("trialAcknowledge"));
  controls.before(consent);
  const accept = button(controls, "trial-confirm", "trialConfirm", () => {
    if (!check.checked) return;
    dialog.remove();
    void run(async () => {
      const data = await send({
        kind: "trialConfirm",
        command: { token: preview.token, acknowledged: true },
      });
      if (data) open(data);
    });
  });
  accept.className = "primary";
  accept.disabled = true;
  check.onchange = () => {
    accept.disabled = !check.checked;
  };
}

/**
 * Prevent switching away from any unsaved editor form.
 * @param editor - Current draft scope.
 * @returns Whether to remain on this screen.
 */
function unsaved(editor: Editor): boolean {
  if (!hasDrafts(editor)) return false;
  status(text("trialDraft"), true);
  return true;
}

/**
 * Calculate a fresh day only on explicit request. Replay requires the user's recorded fields.
 * @param editor - Current saved workspace.
 * @param open - Transition after successful confirmation.
 * @param replay - Use the explicit version 1 recipe.
 */
async function propose(editor: Editor, open: Open, replay: boolean): Promise<void> {
  if (unsaved(editor)) return;
  let proposal: TrialPreview | null = null;
  await run(async () => {
    const command = replay
      ? {
          anchor: isoDay(element<HTMLInputElement>("trial-day").value),
          seed: element<HTMLInputElement>("trial-seed").value.trim(),
          version: 1,
        }
      : { anchor: today() };
    proposal = await send({ kind: "trialPreview", command });
  });
  if (proposal) review(proposal, open);
}

/**
 * Install the optional deterministic replay controls.
 * @param parent - Revealed panel only.
 * @param replay - Request a reviewed copy using supplied version 1 inputs.
 */
function replayFields(parent: HTMLElement, replay: () => void): void {
  const fields = item(parent, "details");
  item(fields, "summary", text("trialReplay"));
  const seed = item(item(fields, "label", text("trialSeed")), "input");
  seed.id = "trial-seed";
  seed.maxLength = 32;
  seed.autocomplete = "off";
  const day = item(item(fields, "label", text("trialAnchor")), "input");
  day.id = "trial-day";
  dateField(day.id, "trialAnchor");
  button(fields, "trial-replay", "trialReplayPreview", replay);
}

/**
 * Keep trial provenance and safe return available even after the menu is hidden on restart.
 * @param area - Visible trial banner.
 * @param editor - Active trial file.
 * @param data - Persisted batch receipt.
 * @param open - Return to the verified original.
 */
function banner(
  area: HTMLElement,
  editor: Editor,
  data: NonNullable<Workspace["trial"]>,
  open: Open,
): void {
  item(area, "strong", text("trialActive"));
  item(area, "span", recipe(data));
  button(area, "trial-return", "trialReturn", () => {
    if (unsaved(editor)) return;
    const edited = editor.drafts.data.revision !== data.initialRevision;
    const { dialog, controls } = prompt(edited ? "trialEdited" : "trialUnedited");
    button(controls, "trial-keep", "trialKeep", () => {
      dialog.remove();
      void run(async () => {
        const original = await send({ kind: "trialReturn" });
        if (original) open(original);
      });
    });
  });
}

/**
 * Count semantic button activations only. Reloading the WebView resets the reveal.
 * @param editor - Current workspace, excluding restore previews.
 * @param open - Follow a verified change of repository.
 */
export function trial(editor: Editor, open: Open): void {
  const area = element("trials");
  const data = editor.drafts.data;
  if (data.trial) return banner(area, editor, data.trial, open);
  if (!data.writable) return;
  /** Render only on the seventh activation or later redraws in this session. */
  function reveal(): void {
    const panel = item(area, "details");
    item(panel, "summary", text("trialDeveloper"));
    button(panel, "trial-preview", "trialPopulate", () => {
      void propose(editor, open, false);
    });
    replayFields(panel, () => {
      void propose(editor, open, true);
    });
    measure();
    const diagnostics = item(panel, "button", "Local diagnostics");
    diagnostics.type = "button";
    diagnostics.onclick = () => void run(() => inspect(editor));
    inPlace(panel, editor, today);
    panel.open = true;
  }
  if (activations >= 7) reveal();
  element("version").onclick = () => {
    if (++activations !== 7) return;
    reveal();
    element("trial-preview").focus();
  };
}
