/** @file Read-only provenance, agenda suggestions and meeting commands for the active document. */
import type { Editor } from "./editor";
import { element } from "./elements";
import { toolbar } from "./features";
import { icon, glyph } from "./symbol";
import { text } from "./labels";
import { button, caption, type Book } from "./sessionbook-common";
import { postpone } from "./sessionbook-postpone";
import { dates } from "./sessionbook-series";
import { catalogue, suggestions, wording } from "./sessionbook-templates";

/**
 * Link both ends of a carryover, omitting unavailable targets from navigation.
 * @param editor - Current document.
 * @param parent - Context for one agenda point.
 * @param id - Other endpoint of this edge.
 * @param source - Whether this links to an earlier meeting.
 */
function reference(editor: Editor, parent: HTMLElement, id: string, source: boolean): void {
  const data = editor.drafts.data;
  const point = data.points.find((p) => p.id === id);
  const item = data.meetings.find((m) => m.id === point?.meetingId);
  if (!item) {
    if (source) parent.append(text("sbUnknown"));
    return;
  }
  const name = text(source ? "sbOriginal" : "sbLater", { meeting: caption(data, item) });
  parent.append(button("carry-" + id, name, () => editor.openRecord("meeting", item.id, "point-" + id)));
}

/**
 * Display the template as accepted, plus exact question links and explicit postponement.
 * @param editor - Meeting editor.
 * @param book - Projected catalogue and metadata.
 * @param id - Current point.
 */
function details(editor: Editor, book: Book, id: string): void {
  const row = element("point-" + id);
  const area = document.createElement("div");
  area.className = "session-context";
  const item = book.citations.find((c) => c.pointId === id);
  if (item) wording(area, item);
  for (const origin of book.origins) {
    if (origin.pointId === id) reference(editor, area, origin.sourceId, true);
    if (origin.sourceId === id) reference(editor, area, origin.pointId, false);
  }
  if (editor.drafts.data.writable) {
    const next = button("postpone-" + id, text("sbPostpone"), () => postpone(editor, id));
    icon(next, "M4 13V6h9M10 3l3 3-3 3M5 13h14M16 9l4 4-4 4M5 18v2h14v-2");
    next.classList.add("postpone-point");
    row.append(next);
  }
  if (area.childNodes.length) row.append(area);
}

/**
 * Keep the library reachable before the first meeting, with no background suggestion lookup.
 * @param editor - Rendered workspace, optionally an older read-only snapshot.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  const book = data.workflows?.sessionbook;
  if (!book) return;
  toolbar("templates", text("sbTemplates"), "M5 4h11v15H5z M9 8h4M9 12h4M19 7h1v14H8", () =>
    catalogue(editor),
  );
  if (editor.view !== "meeting") return;
  const tools = element("meeting-commands");
  dates(editor, tools);
  const points = data.points.filter((point) => point.meetingId === editor.selected);
  for (const point of points) details(editor, book, point.id);
  if (data.writable && points.length)
    tools.append(button("postpone-unanswered", text("sbBulk"), () => postpone(editor)));
  for (const item of tools.querySelectorAll("button")) {
    const paths: Record<string, string> = {
      "reschedule-meeting": "M4 5h16v15H4zM4 10h16M8 3v4m8-4v4M8 15h5",
      "postpone-unanswered": "M4 7h15m-4-4 4 4-4 4M4 17h15m-4-4 4 4-4 4",
    };
    const path = paths[item.id] ?? "M4 11V6h15l-3-3m3 3-3 3M20 13v5H5l3 3m-3-3 3-3";
    if (item.id === "postpone-unanswered") item.prepend(glyph(path));
    else icon(item, path);
  }
  if (element("add-point")) suggestions(editor);
}
