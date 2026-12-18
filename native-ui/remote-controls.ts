/** @file Display only opaque names and validated local history. */
import { command } from "./features";
import { dateTime, errorMessage, text, type Label } from "./labels";
import { node } from "./week-controls";

/** Only two device-local remote backup adapters. */
type Provider = "dav" | "drive";
/** Serializable settings validated again by the host. */
interface Policy {
  daily: number;
  weekly: number;
  monthly: number;
  intervalHours: number;
}
/** Delivery receipt shown independently of untrusted candidates. */
interface Version {
  name: string;
  time: number;
  revision: number;
  manual: boolean;
  pinned: boolean;
}
/** One selected collection and its verified history. */
interface Destination {
  provider: Provider;
  binding: string;
  account: string;
  folder: string;
  policy: Policy;
  history: Version[];
  candidates: string[];
  automatic: boolean;
  qualified: boolean;
  downloaded?: boolean;
  pending: boolean;
  failure: string | null;
}
/** Local status omits credentials, paths and returned provider IDs. */
export interface Report {
  bytes: number;
  keys: boolean;
  driveAvailable: boolean;
  destinations: Destination[];
  busy: Provider[];
  errors: Partial<Record<Provider, string>>;
}
/** Transport action using only binding-specific payloads. */
export type Submit = (payload: object) => void;

/** Create a text field without browser password storage.
 * @param parent - Local form container.
 * @param key - Visible localized field name.
 * @param value - Existing content.
 * @returns A detached-data input.
 */
function field(parent: HTMLElement, key: Label, value = ""): HTMLInputElement {
  const label = node("label", text(key));
  const control = node("input");
  control.value = value;
  control.autocomplete = "off";
  label.append(control);
  parent.append(label);
  return control;
}

/** Nothing is contacted until the appropriate provider command is selected.
 * @param section - Destination controls.
 * @param provider - Explicit adapter.
 * @param available - Does this build have a Drive registration?
 * @param submit - Serialized task runner.
 */
function connect(section: HTMLElement, provider: Provider, available: boolean, submit: Submit): void {
  if (provider === "dav") {
    const url = field(section, "remoteEndpoint");
    const user = field(section, "remoteUsername");
    section.append(
      node("p", text("remoteDavInfo")),
      command(text("remoteTest"), () =>
        submit({
          kind: "webdav",
          endpoint: url.value.trim(),
          username: user.value.trim(),
          consent: true,
        }),
      ),
    );
  } else if (available) {
    const folder = field(section, "remoteFolder", "Daymark");
    section.append(
      node("p", text("remoteDriveInfo")),
      command(text("remoteAuthorize"), () =>
        submit({ kind: "authorize", folder: folder.value.trim(), consent: true }),
      ),
    );
  } else section.append(node("p", text("drive_configuration")));
}

/** A local policy changes only after confirmation, independent of the other service.
 * @param target - Local schedule.
 * @param submit - Host task runner.
 * @returns Keyboard-operable retention editor.
 */
function settings(target: Destination, submit: Submit): HTMLElement {
  const details = node("details");
  details.append(node("summary", text("scheduleSettings")), node("p", text("scheduleRetention")));
  const automatic = field(details, "remoteAutomatic");
  automatic.type = "checkbox";
  automatic.checked = target.automatic;
  const policy = { ...target.policy };
  const labels: Record<keyof Policy, Label> = {
    daily: "scheduleDaily",
    weekly: "scheduleWeekly",
    monthly: "scheduleMonthly",
    intervalHours: "scheduleInterval",
  };
  for (const key of Object.keys(labels) as (keyof Policy)[]) {
    const control = field(details, labels[key], String(policy[key]));
    control.type = "number";
    control.min = key === "intervalHours" ? "1" : "0";
    control.oninput = () => {
      policy[key] = control.valueAsNumber;
    };
  }
  details.append(
    command(text("scheduleSave"), () =>
      submit({ kind: "configure", provider: target.provider, policy, automatic: automatic.checked }),
    ),
  );
  return details;
}

/** Distinguish locally verified receipts from names discovered in an untrusted listing.
 * @param target - Selected collection.
 * @param keys - Availability of a local key for verification.
 * @param submit - Host task runner.
 * @returns Version controls.
 */
function versions(target: Destination, keys: boolean, submit: Submit): HTMLElement {
  const details = node("details");
  const provider = target.provider;
  details.append(node("summary", text("scheduleVersions")), node("p", text("remoteRecovery")));
  for (const item of target.history) {
    const row = node(
      "div",
      text("scheduleVersion", { number: item.revision, time: dateTime(item.time) }),
    );
    if (item.manual) row.append(node("span", text("scheduleProtected")));
    else
      row.append(
        command(text(item.pinned ? "scheduleUnpin" : "schedulePin"), () =>
          submit({ kind: "pin", provider, version: item.name, pinned: !item.pinned }),
        ),
      );
    if (keys)
      row.append(
        command(text("remoteVerify"), () => submit({ kind: "download", provider, version: item.name })),
      );
    details.append(row);
  }
  details.append(command(text("remoteFind"), () => submit({ kind: "list", provider })));
  for (const version of target.candidates) {
    const row = node("div", text("remoteCandidate", { name: version }));
    if (keys)
      row.append(command(text("remoteVerify"), () => submit({ kind: "download", provider, version })));
    details.append(row);
  }
  details.open = target.candidates.length > 0;
  return details;
}

/** Summarize the last successful upload and protect disconnect behind a second action.
 * @param section - Destination container.
 * @param target - Current provider enrollment.
 * @param keys - Whether verification is possible.
 * @param submit - Host task runner.
 */
function controls(section: HTMLElement, target: Destination, keys: boolean, submit: Submit): void {
  const provider = target.provider;
  const last = target.history[0];
  const disconnect = node("details");
  disconnect.append(
    node("summary", text("remoteDisconnect")),
    node("p", text("remoteDisconnectAsk")),
    command(text("scheduleRemoveYes"), () => submit({ kind: "disconnect", provider })),
  );
  section.append(
    node("strong", [target.account, target.folder].filter(Boolean).join(" · ")),
    node(
      "p",
      target.automatic
        ? text("remoteScheduled", { hours: target.policy.intervalHours })
        : text("remoteManual"),
    ),
    node(
      "p",
      last
        ? text("scheduleLast") +
            " · " +
            text("scheduleVersion", { number: last.revision, time: dateTime(last.time) })
        : text("scheduleNever"),
    ),
  );
  if (provider === "dav")
    section.append(node("p", text(target.qualified ? "remoteQualified" : "remoteBackupOnly")));
  if (target.downloaded) section.append(node("p", text("remoteDownloaded"), "remote-hint"));
  if (target.pending) section.append(node("p", text("remotePending")));
  if (keys)
    section.append(
      command(text(target.pending ? "scheduleRetry" : "scheduleManual"), () =>
        submit({ kind: "backup", provider }),
      ),
    );
  section.append(settings(target, submit), versions(target, keys, submit), disconnect);
}

/** Show the pending state while leaving the other provider independently available.
 * @param data - Redacted status.
 * @param provider - Adapter visible in this section.
 * @param submit - Host task runner.
 * @returns Compact destination panel.
 */
export function providerPanel(data: Report, provider: Provider, submit: Submit): HTMLElement {
  const section = node("section");
  section.dataset.provider = provider;
  section.append(node("h3", text(provider === "dav" ? "remoteDav" : "remoteDrive")));
  const target = data.destinations.find((t) => t.provider === provider);
  const failure = data.errors[provider] ?? target?.failure;
  if (failure) section.append(node("p", errorMessage(new Error(failure)), "error"));
  if (data.busy.includes(provider)) {
    section.append(
      node("p", text("remoteActive")),
      command(text("remoteStop"), () => submit({ kind: "cancel", provider })),
    );
  } else if (target)
    controls(section, target, data.keys, (payload) => submit({ ...payload, binding: target.binding }));
  else connect(section, provider, data.driveAvailable, submit);
  return section;
}
