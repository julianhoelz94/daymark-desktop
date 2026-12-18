/** @file Compare peer versions using plain text and navigate received records by stable identity. */
import type { Editor } from "./editor";
import { command } from "./features";
import { calendarDay, text } from "./labels";

/** A stable navigation target retained through renames. */
export interface Received {
  id: string;
  target: string;
  action: string;
}

/** One alternative is an array of typed row images. */
interface Image {
  table: string;
  fields: Record<string, string | number | null | string[]> | null;
}

/** Local alternatives are recomputed by the owner at the reviewed revision. */
export interface Conflict extends Received {
  device: string;
  revision: number;
  base: Image[];
  local: Image[];
  remote: Image[];
  text: boolean;
}

/** An explicit choice never carries a user-supplied record image. */
export type Selection = "local" | "remote" | "both";

/**
 * Append text from the current file without HTML interpretation.
 * @param host - Current comparison panel.
 * @param tag - Fixed element name.
 * @param content - Trusted label or plain record content.
 * @returns Mounted element.
 */
export function add(host: HTMLElement, tag: string, content = ""): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = content;
  host.append(element);
  return element;
}

/**
 * Find the live record owning a referenced reply, occurrence or meeting.
 * @param editor - Current file.
 * @param item - Change carrying a target ID.
 * @returns Optional destination if it still exists.
 */
function destination(editor: Editor, item: Received) {
  const data = editor.drafts.data;
  const occurrence = data.occurrences.find((o) => o.id === item.target);
  const task = data.tasks.find((t) => t.id === (occurrence?.taskId ?? item.target));
  if (task) return { view: "action" as const, record: task };
  const reply = data.replies.find((r) => r.id === item.target);
  const point = data.points.find((p) => p.id === (reply?.pointId ?? item.target));
  const meeting = data.meetings.find((m) => m.id === (point?.meetingId ?? item.target));
  if (meeting) return { view: "meeting" as const, record: meeting };
}

/**
 * Render portable action and field names while preserving user-written text.
 * @param key - Technical identifier.
 * @returns Space-separated label.
 */
function words(key: string): string {
  return key
    .replaceAll("_", " ")
    .replaceAll(".", " · ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

/**
 * Offer a direct link only when a live matching record is still available.
 * @param panel - Current dialog.
 * @param editor - Workspace used for navigation.
 * @param records - Most recent accepted changes.
 */
export function recent(panel: HTMLDialogElement, editor: Editor, records: Received[]): void {
  add(panel, "h3", text("syncReceived"));
  if (!records.length) add(panel, "p", text("syncRecentEmpty"));
  for (const record of records) {
    const target = destination(editor, record);
    const name = words(record.action);
    if (target) {
      const link = command(target.record.title + " · " + name, () => {
        panel.close();
        editor.openRecord(target.view, target.record.id);
      });
      link.className = "link sync-received";
      panel.append(link);
    } else add(panel, "p", name + " · " + record.target);
  }
}

/**
 * Keep German calendar dates and multi-line prose intact, including empty states.
 * @param record - One side of a row comparison.
 * @param key - Field to display.
 * @returns Safe field text.
 */
function display(record: Image, key: string): string {
  if (!record.fields) return text("timelineAbsent");
  const value = record.fields[key];
  if (Array.isArray(value)) return value.map(calendarDay).join(", ") || text("timelineBlank");
  if (value === null || value === "") return text("timelineBlank");
  if (/^(day|due_day|original_key|through_day)$/.test(key) && typeof value === "string")
    return calendarDay(value);
  return String(value);
}

/**
 * Highlight fields that differ between the current file and incoming proposal.
 * @param host - Section within one comparison.
 * @param images - Reviewed record versions.
 * @param other - Optional parallel row images for omitting unchanged fields.
 */
function values(host: HTMLElement, images: Image[], other?: Image[]): void {
  for (const [index, row] of images.entries()) {
    const opposite = other?.[index]?.fields;
    const keys = Object.keys(row.fields ?? opposite ?? {});
    if (!keys.length) add(host, "p", text("timelineAbsent"));
    for (const key of keys) {
      if (opposite && row.fields && JSON.stringify(opposite[key]) === JSON.stringify(row.fields[key]))
        continue;
      add(host, "small", words(row.table + "." + key));
      add(host, "p", display(row, key));
    }
  }
}

/**
 * Present both alternatives, origin and optional baseline before any decision.
 * @param panel - Sync center.
 * @param editor - Bound workspace.
 * @param item - Latest server-checked pair.
 * @param revision - Current local revision at comparison time.
 * @param choose - Decision handler.
 */
export function compare(
  panel: HTMLDialogElement,
  editor: Editor,
  item: Conflict,
  revision: number,
  choose: (choice: Selection) => void,
): void {
  const host = add(panel, "section");
  host.className = "sync-conflict";
  const title = destination(editor, item)?.record.title ?? item.target;
  add(host, "h3", title + " · " + words(item.action));
  add(
    host,
    "small",
    text("syncReviewFrom", { remote: item.revision, device: item.device, local: revision }),
  );
  const grid = add(host, "div");
  grid.className = "sync-comparison";
  for (const [key, images, other] of [
    ["syncHere", item.local, item.remote],
    ["syncRemote", item.remote, item.local],
  ] as const) {
    const column = add(grid, "div");
    add(column, "strong", text(key));
    values(column, images, other);
  }
  const base = add(host, "details");
  add(base, "summary", text("syncPrevious"));
  values(base, item.base);
  const controls = add(host, "div");
  controls.className = "sync-actions";
  controls.append(
    command(text("syncChoiceLocal"), () => choose("local")),
    command(text("syncChoiceRemote"), () => choose("remote")),
  );
  if (item.text) controls.append(command(text("syncChoiceBoth"), () => choose("both")));
  controls.append(
    command(text("syncChoiceLater"), () => {
      const confirmation = document.createElement("p");
      confirmation.textContent = text("syncLater");
      confirmation.tabIndex = -1;
      host.replaceChildren(confirmation);
      confirmation.focus();
    }),
  );
}
