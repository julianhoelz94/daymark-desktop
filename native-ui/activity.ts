/** @file Grouped history filters with exact revision comparison and source navigation. */
import type { Editor } from "./editor";
import type { HistoryEvent } from "./timeline";
import { compare } from "./timeline-view";
import { inspectTimeline, dialog } from "./features";
import { button, node } from "./week-controls";
import { control } from "./reports";
import { dateTime } from "./labels";
import { run } from "./elements";

/** Includes every touched owner, so moving several cards is still one change. */
interface Action extends HistoryEvent {
  ids: string[];
}
/** A live source identified without resolving a title back to a record. */
interface Source {
  title: string;
  topicId: string;
  open: () => void;
}

/** Index current owners once. Deleted targets remain available for comparison.
 * @param editor - Active workspace.
 * @returns Identity to source map.
 */
function sources(editor: Editor) {
  const data = editor.drafts.data;
  const map = new Map<string, Source>();
  for (const t of data.tasks) map.set(t.id, { ...t, open: () => editor.openRecord("action", t.id) });
  for (const m of data.meetings) map.set(m.id, { ...m, open: () => editor.openRecord("meeting", m.id) });
  return map;
}

/** Use the same calendar convention for timestamps and date filters.
 * @param ms - Journal timestamp.
 * @returns Local civil day.
 */
function day(ms: number) {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((v) => String(v).padStart(2, "0"))
    .join("-");
}

/** Read one page at a time and stop immediately when the dialog is dismissed.
 * @param editor - Originating repository.
 * @param panel - Current activity list.
 * @returns Revision headers only.
 */
async function fetchEvents(editor: Editor, panel: HTMLElement) {
  const entries: Action[] = [];
  while (panel.isConnected) {
    const page = (await inspectTimeline(editor, {
      kind: "activity",
      before: entries.at(-1)?.revision,
    })) as { events: Action[] };
    entries.push(...page.events);
    if (page.events.length < 20) break;
  }
  return entries;
}

/** Provide narrowing controls across all pages without duplicating linked creations.
 * @param editor - Active file.
 */
export function activity(editor: Editor) {
  const panel = dialog("Activity");
  panel.classList.add("reports");
  const bar = node("div", "", "report-fields"),
    out = node("section", "Loading activity…", "report-results");
  panel.append(bar, out);
  const map = sources(editor);
  const topics = Object.fromEntries(editor.drafts.data.topics.map((t) => [t.id, t.title]));
  const topic = control(bar, "Topic", { "": "All topics", ...topics });
  const item = control(bar, "Item", {
    "": "All items",
    ...Object.fromEntries([...map].map(([id, r]) => [id, r.title + " · " + id.slice(0, 8)])),
  });
  const from = control(bar, "From"),
    end = control(bar, "Through");
  void run(async () => {
    const entries = await fetchEvents(editor, panel);
    /** List distinct event properties. @param key - Selected property. @returns Unique options. */
    const choices = (key: "device" | "action") =>
      Object.fromEntries(entries.map((e) => [e[key], e[key]]));
    const device = control(bar, "Device", { "": "All devices", ...choices("device") });
    const action = control(bar, "Action", { "": "All actions", ...choices("action") });
    /** Match headings and local dates. @param event - One action. @returns Whether it belongs to the current interval. */
    const matches = (event: Action) => {
      const date = day(event.time);
      return (
        (!device.value || event.device === device.value) &&
        (!action.value || event.action === action.value) &&
        date >= from.value &&
        (!end.value || date <= end.value)
      );
    };
    /** Apply filters without loading journal bodies. */
    const refresh = () => {
      out.replaceChildren();
      for (const event of entries) {
        if (!matches(event)) continue;
        const ids = new Set([event.target, ...event.ids]);
        if (item.value && !ids.has(item.value)) continue;
        if (
          topic.value &&
          ![...ids].some((id) => id === topic.value || map.get(id)?.topicId === topic.value)
        )
          continue;
        const row = node("section", "", "activity-row");
        row.append(
          button(event.action + " · " + dateTime(event.time), () => compare(editor, event.revision)),
          node("small", "Revision " + event.revision + " · " + event.device + " · " + event.change),
        );
        for (const id of ids) {
          const source = map.get(id);
          if (source) row.append(button(source.title, source.open));
        }
        out.append(row);
      }
      out.prepend(node("strong", out.childElementCount + " changes"));
    };
    bar.onchange = refresh;
    refresh();
  });
}
