/** @file A small window-local list of record identities, independent of labels and search terms. */
import type { Editor } from "./editor";
import type { Hit } from "./search-index";

/** Retain only the identity and kind. Dereference again after each refresh. */
type Visit = { id: string; kind: "action" | "meeting" };
const history = new WeakMap<Editor, { owner: string; visits: Visit[] }>();

/** Remember up to four visits inside this editor. Rebinding starts an empty list.
 * @param editor - Current screen and repository.
 */
export function visit(editor: Editor): void {
  const owner = editor.drafts.data.repositoryId;
  const previous = history.get(editor);
  const visits = previous?.owner === owner ? previous.visits : [];
  const { view, selected } = editor;
  if (view === "action" || view === "meeting") {
    const index = visits.findIndex((item) => item.id === selected && item.kind === view);
    if (index >= 0) visits.splice(index, 1);
    visits.unshift({ id: selected, kind: view });
  }
  history.set(editor, { owner, visits: visits.slice(0, 4) });
}

/** Resolve recent, still-visible alternatives to the current document.
 * @param editor - Committed local snapshot.
 * @returns Recent task and meeting hits.
 */
export function recent(editor: Editor): Hit[] {
  const data = editor.drafts.data;
  const records = history.get(editor);
  if (records?.owner !== data.repositoryId) return [];
  const hits: Hit[] = [];
  for (const { id, kind } of records.visits) {
    if (editor.selected === id && editor.view === kind) continue;
    const meeting = kind === "meeting" ? data.meetings.find((item) => item.id === id) : undefined;
    const item = kind === "meeting" ? meeting : data.tasks.find((item) => item.id === id);
    if (!item) continue;
    const topic = data.topics.find((t) => t.id === item.topicId);
    if (!topic || topic.archived) continue;
    hits.push({ id, field: meeting ? "searchMeeting" : "searchTask", topic, meeting, body: item.title });
  }
  return hits;
}
