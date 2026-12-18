/** @file Device-local File → Backups controls. Never send a displayed path back to the host. */
import { batchRecovery } from "./health-batch";

import { send } from "./bridge";
import type { Editor } from "./editor";
import { click, element, run } from "./elements";
import { dateTime, errorMessage, label, text, type Label } from "./labels";

/** Frequency in elapsed hours and numbers of occupied calendar periods to retain. */
interface Policy {
  intervalHours: number;
  daily: number;
  weekly: number;
  monthly: number;
}

/** One stored version as verified by the local service. */
interface Version {
  id: string;
  revision: number;
  time: number;
  manual: boolean;
  pinned: boolean;
  location: string;
}

/** State of a single folder independent of any other destination. */
interface Destination {
  id: string;
  location: string;
  next: number;
  pending: number | null;
  failure: string | null;
  policy: Policy;
  history: Version[];
}

/** A response is always scoped to the current host-bound repository. */
export interface BackupPlan {
  destinations: Destination[];
}

/** An operation from a settings control, containing only opaque IDs or small numeric settings. */
type Submit = (request: object) => Promise<void>;

/**
 * Append text, including user-selected names, without treating it as markup.
 * @param parent - Container to extend.
 * @param tag - Element name.
 * @param value - Optional localized or user-selected text.
 * @returns Appended node.
 */
function add<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  value = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = value;
  parent.append(node);
  return node;
}

/**
 * Bind a keyboard-operable control through the existing guarded action runner.
 * @param parent - Destination or panel command row.
 * @param key - English label key.
 * @param action - Serialized operation.
 */
function button(parent: HTMLElement, key: Label, action: () => Promise<void>): void {
  const node = add(parent, "button");
  node.type = "button";
  label(node, key);
  node.onclick = () => run(action);
}

/**
 * Configure one target independently. The native worker revalidates every field.
 * @param parent - Target section.
 * @param target - Current committed settings and destination handle.
 * @param submit - Refresh the settings after the operation.
 */
function settings(parent: HTMLElement, target: Destination, submit: Submit): void {
  const details = add(parent, "details");
  add(details, "summary", text("scheduleSettings"));
  add(details, "p", text("scheduleRetention"));
  const form = add(details, "form");
  const keys: Record<keyof Policy, Label> = {
    intervalHours: "scheduleInterval",
    daily: "scheduleDaily",
    weekly: "scheduleWeekly",
    monthly: "scheduleMonthly",
  };
  for (const field of Object.keys(keys) as (keyof Policy)[]) {
    const input = add(add(form, "label", text(keys[field])), "input");
    input.type = "number";
    input.required = true;
    input.name = field;
    input.min = field === "intervalHours" ? "1" : "0";
    input.max = field === "intervalHours" ? "8760" : "10000";
    input.value = String(target.policy[field]);
  }
  add(form, "button", text("scheduleSave")).type = "submit";
  form.onsubmit = (event) => {
    event.preventDefault();
    const policy = Object.fromEntries(
      Array.from(form.querySelectorAll("input"), (node) => [node.name, node.valueAsNumber]),
    );
    void run(() => submit({ kind: "configure", id: target.id, policy }));
  };
}

/**
 * Display a human-readable revision, time and location for each protected version.
 * @param parent - Target card.
 * @param target - Recorded verified versions, newest first.
 * @param submit - Pin or unpin one automatic version.
 */
function history(parent: HTMLElement, target: Destination, submit: Submit): void {
  const details = add(parent, "details");
  add(details, "summary", text("scheduleVersions"));
  for (const version of target.history) {
    const item = add(details, "div");
    add(
      item,
      "strong",
      text("scheduleVersion", { number: version.revision, time: dateTime(version.time) }),
    );
    add(item, "p", version.location);
    if (version.manual) add(item, "span", text("scheduleProtected"));
    else
      button(item, version.pinned ? "scheduleUnpin" : "schedulePin", () =>
        submit({ kind: "pin", id: target.id, version: version.id, pinned: !version.pinned }),
      );
  }
}

/**
 * View and manage a single destination, including failures while disconnected.
 * @param parent - Backup panel.
 * @param target - State and failure of this destination only.
 * @param submit - Operation scoped to the current repository.
 */
function card(parent: HTMLElement, target: Destination, submit: Submit): void {
  const section = add(parent, "section");
  const last = target.history[0];
  add(section, "h3", target.location);
  const details = add(section, "dl");
  add(details, "dt", text("scheduleLast"));
  add(
    details,
    "dd",
    last
      ? text("scheduleVersion", { number: last.revision, time: dateTime(last.time) })
      : text("scheduleNever"),
  );
  add(details, "dt", text("scheduleNext"));
  add(details, "dd", target.pending === null ? dateTime(target.next) : text("scheduleWhenOpen"));
  add(
    section,
    "p",
    target.pending === null
      ? text("scheduleReady")
      : text("schedulePending", { number: target.pending }),
  );
  if (target.failure) {
    const message = errorMessage(new Error(target.failure));
    add(section, "p", text("scheduleFailed", { message })).className = "error";
  }
  button(section, target.pending === null ? "scheduleManual" : "scheduleRetry", () =>
    submit({ kind: "manual", id: target.id }),
  );
  settings(section, target, submit);
  if (last) history(section, target, submit);
  const remove = add(section, "details");
  add(remove, "summary", text("scheduleRemove"));
  add(remove, "p", text("scheduleKeep"));
  button(remove, "scheduleRemoveYes", () => submit({ kind: "remove", id: target.id }));
}

/**
 * Bind the toolbar without touching any unsaved editor fields or selecting a file.
 * @param editor - The active, host-bound editing view.
 */
export function schedule(editor: Editor): void {
  const panel = element("schedules");
  const toggle = element("schedules-open");
  toggle.hidden = !editor.drafts.data.writable;
  toggle.setAttribute("aria-controls", "schedules");
  toggle.setAttribute("aria-expanded", "false");
  panel.hidden = true;
  /** Show the committed state returned by the host. @param plan - Current destination statuses. */
  function show(plan: BackupPlan): void {
    panel.replaceChildren();
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    add(panel, "h2", text("scheduleTitle"));
    add(panel, "p", text("scheduleHelp"));
    const controls = add(panel, "div");
    button(controls, "scheduleAdd", async () => {
      const added = await send({ kind: "addDestination" });
      if (added) show(added);
    });
    button(controls, "scheduleRefresh", () => submit({ kind: "status" }));
    if (!plan.destinations.length) add(panel, "p", text("scheduleEmpty"));
    for (const target of plan.destinations) card(panel, target, submit);
    const restore = add(controls, "button", text("schedulePreview"));
    restore.type = "button";
    restore.onclick = () => element("preview").click();
    batchRecovery(controls, editor);
  }
  /** Refresh only on successful responses. @param command - Local operation without a path. */
  async function submit(command: object): Promise<void> {
    const result = await send({ kind: "schedule", command });
    if (result) show(result);
  }
  click("schedules-open", async () => {
    if (panel.hidden) await submit({ kind: "status" });
    else {
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    }
  });
}
