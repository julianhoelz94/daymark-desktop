/** @file Text-only rendering of reviewed source records, discrepancies and field choices. */
import { text, type Label, english } from "./labels";
import { node } from "./week-controls";

/** A single local comparison item, with no executable markup. */
interface Change {
  kind: string;
  field: string;
  key: string;
  required: boolean;
  base: unknown;
  source: unknown;
  pilot: unknown;
}

/** Visible proposal or persisted outcome. */
export interface Review {
  token?: string;
  fingerprint: string;
  compare: boolean;
  store: string;
  counts: Record<string, number>;
  names: Record<string, string>;
  folders: Record<string, string>;
  topics: Record<string, Record<string, number>>;
  mapping: Record<string, string>;
  warnings: { reason: string; location: string }[];
  boards: { title: string; topicId: string }[];
  changes?: Change[];
  decisions?: Record<string, string>;
  verifiedRows?: number;
  verifiedCounts?: Record<string, number>;
  originals?: string;
}

/** Friendly entity labels for the original schema. */
const names: Record<string, Label> = {
  meeting: "meetings",
  topic: "topicTable",
  task: "migrateTasks",
  occurrence: "occurrenceTable",
  reply: "replyTable",
  point: "pointTable",
  board: "migrateBoard",
  prose: "migrateProse",
};

/** Resolve names only from the English baseline.
 * @param key - Trusted label or a display fallback.
 * @returns Localized label where available.
 */
function caption(key: string): string {
  return Object.hasOwn(english, key) ? text(key as Label) : key;
}

/** Compact entity counts for one topic or the whole source.
 * @param values - Verified counts.
 * @returns A plain paragraph.
 */
function counts(values: Review["counts"]): HTMLElement {
  return node(
    "p",
    Object.entries(values)
      .map(([field, count]) => {
        const name =
          names[field] ?? (Object.hasOwn(english, "table_" + field) ? "table_" + field : field);
        return caption(name) + " " + count;
      })
      .join(" · "),
  );
}

/** Keep all discrepancies individually discoverable in the local review.
 * @param area - Scrollable report.
 * @param data - Folder details.
 */
export function inventory(area: HTMLElement, data: Review): void {
  if (data.verifiedCounts)
    area.append(node("h3", text("migrateFinalCounts")), counts(data.verifiedCounts));
  area.append(node("h3", text("migrateCounts", { store: data.store })), counts(data.counts));
  for (const [id, label] of Object.entries(data.names)) {
    if (!label) continue;
    const row = node("section");
    row.append(node("strong", label), counts(data.topics[id] ?? {}));
    area.append(row);
  }
  for (const board of data.boards)
    area.append(
      node("p", text("migrateBoardLink", { board: board.title, topic: data.names[board.topicId] })),
    );
  const map = node("details");
  map.append(
    node("summary", text("migrateMap")),
    node("small", text("migrateFingerprint", { hash: data.fingerprint })),
  );
  for (const [key, value] of Object.entries(data.mapping)) map.append(node("p", key + " → " + value));
  area.append(map);
  if (data.warnings.length) {
    area.append(node("h3", text("migrateWarnings", { count: data.warnings.length })));
    for (const w of data.warnings)
      area.append(node("p", caption("migrate_" + w.reason) + " · " + w.location, "migrate-warning"));
  }
}

/** Format one original value on a separate line, distinguishing absence from empty strings.
 * @param value - Host-projected field.
 * @returns Human-readable field content.
 */
function display(value: unknown): string {
  return value === null ? text("migrateRemoved") : JSON.stringify(value);
}

/** Show both sides together. No side is preselected.
 * @param area - Local comparison host.
 * @param data - Native review.
 * @returns Explicit decisions indexed by review row.
 */
export function changes(area: HTMLElement, data: Review): Record<string, string> {
  const decisions: Record<string, string> = {};
  if (!data.changes) return decisions;
  area.append(node("h3", text("migrateChanges", { count: data.changes.length })));
  if (data.token) area.append(node("p", text("migrateChoices")));
  data.changes.forEach((change, index) => {
    const row = node("section", "", "migrate-change");
    const heading = caption("migrate_" + change.kind) + " · " + change.key + " " + change.field;
    row.append(node("strong", heading));
    for (const [label, value] of [
      ["migrateBase", change.base],
      ["migratePilot", change.pilot],
      ["migrateSource", change.source],
    ] as const)
      row.append(node("p", text(label) + " · " + display(value)));
    if (change.required) {
      if (data.token) {
        const select = node("select");
        select.setAttribute("aria-label", heading);
        select.add(new Option(text("migrateChoose"), ""));
        select.add(new Option(text("migratePilot"), "pilot"));
        select.add(new Option(text("migrateSource"), "source"));
        select.onchange = () => {
          decisions[index] = select.value;
        };
        row.append(select);
      } else row.append(node("strong", text("migrateSelection", { side: data.decisions![index] })));
    }
    area.append(row);
  });
  return decisions;
}
