/** @file Read-only source checks, private diagnostic export and bounded historical replay. */
import type { Editor } from "./editor";
import { transfer } from "./bridge";
import { element, run, status } from "./elements";
import { command } from "./features";
import { dateTime, text } from "./labels";
import { add, clean, compare, done, panel, type Comparison } from "./health-controls";
export { healthLabels } from "./health-labels";

/** Only measurements are eligible for export. */
interface Report {
  token: string;
  diagnostic: Record<string, number | boolean | null>;
  history: null | {
    revision: number;
    earliest: number;
    gaps: number[];
    more: boolean;
    points: { revision: number; time: number }[];
    snapshots: { id: string; revision: number; time: number }[];
    encrypted: boolean;
  };
}

/** Show individual failures and the exact redacted payload before export.
 * @param host - Results dialog.
 * @param report - Host measurements.
 */
function diagnostics(host: HTMLDialogElement, report: Report): void {
  const data = report.diagnostic;
  add(host, "h3", text(data.verified ? "healthVerified" : "healthWarning"));
  const checks = add(host, "dl", "");
  const keys = {
    verified: "healthIdentity",
    integrity: "healthIntegrity",
    foreign: "healthKeys",
    unique: "healthOccurrences",
    links: "healthLinks",
    resources: "healthHashes",
  } as const;
  add(checks, "dt", text("healthFormat", { version: String(data.schema) }));
  add(checks, "dd", text(data.known ? "healthPass" : "healthFail"));
  for (const [name, title] of Object.entries(keys)) {
    add(checks, "dt", text(title));
    add(checks, "dd", text(data[name] ? "healthPass" : "healthFail"));
  }
  add(host, "p", text("healthCache"));
  const exportArea = add(host, "details", "");
  add(exportArea, "summary", text("healthDetails"));
  add(exportArea, "p", text("healthPrivate"));
  add(exportArea, "pre", JSON.stringify(data, null, 2));
  const save = command(
    text("healthExport"),
    () =>
      void run(async () => {
        const saved = await transfer<boolean | null>("health", { kind: "export", token: report.token });
        done(host);
        if (saved) status(text("healthSaved"));
      }),
  );
  exportArea.append(save);
}

/** Disable inaccessible points and show the closest available revision.
 * @param host - Owned health dialog.
 * @param span - Recent event times and authoritative continuous range.
 */
function history(host: HTMLDialogElement, span: NonNullable<Report["history"]>): void {
  const { revision, earliest, gaps } = span;
  add(host, "h3", text("healthRestore"));
  add(host, "p", text("healthRange", { first: earliest, last: revision }));
  if (gaps.length)
    add(
      host,
      "p",
      text("healthGaps", { numbers: gaps.join(", ") + (span.more ? "…" : ""), first: earliest }),
    );
  const times = add(host, "details", "");
  add(times, "summary", text("healthTimes"));
  for (const row of span.points)
    add(times, "p", text("healthWhen", { revision: row.revision, time: dateTime(row.time) }));
  const label = add(host, "label", text("healthRevision"));
  const input = add(label, "input", "");
  input.id = "health-revision";
  input.type = "number";
  input.required = true;
  input.min = String(earliest);
  input.max = String(revision);
  input.value = String(revision);
  const point = command(
    text("healthCompare"),
    () =>
      void run(async () => {
        const review = await transfer<Comparison>("health", {
          kind: "point",
          target: input.valueAsNumber,
          revision,
        });
        compare(host, review);
      }),
  );
  point.id = "health-compare";
  input.oninput = () => {
    point.disabled = !input.checkValidity();
  };
  const snapshot = command(
    text("healthSnapshot"),
    () =>
      void run(async () => {
        const review = await transfer<Comparison | null>("health", { kind: "snapshot", revision });
        if (review) compare(host, review);
      }),
  );
  host.append(point);
  if (!span.encrypted) host.append(snapshot);
  if (span.snapshots.length) {
    const files = add(host, "details", "");
    add(files, "summary", text("healthRetained"));
    add(files, "p", text("healthRecheck"));
    for (const entry of span.snapshots) {
      files.append(
        command(
          text("healthWhen", { revision: entry.revision, time: dateTime(entry.time) }),
          () =>
            void run(async () => {
              compare(
                host,
                await transfer<Comparison>("health", { kind: "retained", revision, id: entry.id }),
              );
            }),
        ),
      );
    }
  }
  add(host, "p", text("healthFirst"));
}

/** Inspect either a selected closed file or the exact active head.
 * @param revision - Current revision, absent on the picker.
 */
async function inspect(revision?: number): Promise<void> {
  const request = revision === undefined ? { kind: "inspectFile" } : { kind: "check", revision };
  const report = await transfer<Report | null>("health", request);
  if (!report) return;
  const host = panel("healthStatus");
  diagnostics(host, report);
  if (report.history) history(host, report.history);
}

/** Add a compact route for files that cannot be opened normally. */
export function healthPicker(): void {
  const button = command(text("healthInspect"), () => void run(() => inspect()));
  button.id = "health-inspect";
  button.className = "link";
  document.querySelector("#picker > section")!.append(button);
}

/** Add health and point recovery only to complete version-four workspaces.
 * @param editor - Active document.
 */
export function mount(editor: Editor): void {
  if (editor.drafts.data.schemaVersion !== 5 || !editor.drafts.data.writable) return;
  const button = command(text("healthOpen"), () =>
    clean(editor, () => inspect(editor.drafts.data.revision)),
  );
  button.id = "health-open";
  element("file-commands").append(button);
}
