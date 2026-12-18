/** @file Rank commands, record fields and resource titles together in a repository-local list. */
import type { Choice } from "./command-actions";
import type { Editor } from "./editor";
import { recent } from "./command-recent";
import { catalogue } from "./sessionbook-templates";
import { mentionText } from "./mention-data";
import { openResource } from "./resources";
import { openBeside, openInTab } from "./tabs";
import { text } from "./labels";
import { lookup, context } from "./search";
import type { Hit } from "./search-index";

/** Resolve the record by identity. The surrounding menu also rejects a replaced snapshot.
 * @param editor - Current binding.
 * @param hit - Indexed record and any exact child focus.
 * @returns An executable result.
 */
function record(editor: Editor, hit: Hit): Choice {
  const child = hit.field === "point" || hit.field === "reply";
  const kind = child ? hit.field : hit.meeting ? "meeting" : hit.field === "topic" ? "topic" : "task";
  const id = hit.id;
  return {
    id: hit.id,
    title: mentionText(editor.drafts.data, hit.body),
    beside: () => openBeside(editor, kind, id),
    tab: () => openInTab(editor, kind, id),
    detail: context(hit),
    run: () => {
      const data = editor.drafts.data;
      if (!data.topics.some((t) => t.id === hit.topic.id)) return;
      if (hit.meeting && !data.meetings.some((m) => m.id === hit.meeting!.id)) return;
      if (hit.field === "topic") editor.chooseTopic(hit.id);
      else if (hit.meeting) editor.openRecord("meeting", hit.meeting.id, hit.focus);
      else editor.openRecord("action", hit.id, "action-name");
    },
  };
}

/** Prefer a complete title, then a prefix, then any literal substring.
 * @param title - Displayed text.
 * @param query - Normalized input.
 * @returns Ascending relevance group or negative for absent.
 */
function rank(title: string, query: string): number {
  const folded = title.trim().normalize("NFC").toLowerCase().replaceAll("ß", "ss");
  if (folded === query) return 0;
  if (folded.startsWith(query)) return 1;
  return folded.includes(query) ? 2 : -1;
}

/** Search the same snapshot used for sidebar results. Never save a typed command.
 * @param editor - Current tab.
 * @param input - Filter text.
 * @param rows - Actions or shortcut descriptions in contextual order.
 * @param help - Limit matches to keyboard reference entries.
 * @param ready - Refresh when the current snapshot finishes indexing.
 * @returns Ranked matches and any outstanding index status.
 */
export function results(
  editor: Editor,
  input: string,
  rows: Choice[],
  help: boolean,
  ready: () => void,
) {
  const phrase = input.trim().normalize("NFC").toLowerCase().replaceAll("ß", "ss");
  if (!phrase) {
    const visits = help ? [] : recent(editor).map((hit) => record(editor, hit));
    return { rows: [...rows.slice(0, 3), ...visits, ...rows.slice(3)], notice: "" };
  }
  const groups: Choice[][] = [[], [], []];
  for (const row of rows) {
    const value = rank(row.title, phrase);
    const score = value < 0 && row.key ? rank(row.key, phrase) : value;
    groups[score]?.push(row);
  }
  const hits = help ? [] : lookup(editor, phrase, ready);
  if (typeof hits === "string")
    return { rows: groups.flat(), notice: text(hits === "failed" ? "searchError" : "searchBuilding") };
  const current = hits.filter((hit) => hit.topic.id === editor.topic);
  const rest = hits.filter((hit) => hit.topic.id !== editor.topic);
  for (const hit of [...current, ...rest]) groups[rank(hit.body, phrase)].push(record(editor, hit));
  if (!help) {
    resources(editor, groups, phrase);
    templates(editor, groups, phrase);
  }
  return { rows: groups.flat(), notice: "" };
}

/** Include attachment metadata without reading the file or resolving an external URL.
 * @param editor - Current tab and file.
 * @param groups - Ranked choices.
 * @param phrase - Normalized input.
 */
function resources(editor: Editor, groups: Choice[][], phrase: string): void {
  const data = editor.drafts.data;
  const topics = new Map(data.topics.map((topic) => [topic.id, topic]));
  for (const item of data.workflows?.resources?.items ?? []) {
    const score = rank(item.title, phrase);
    const topic = topics.get(item.topicId);
    if (score < 0 || !topic || topic.archived) continue;
    groups[score].push({
      id: item.id,
      title: item.title,
      detail: text("resource") + " · " + topic.title,
      run: () => openResource(editor, item.id),
      beside: () => openBeside(editor, "resource", item.id),
      tab: () => openInTab(editor, "resource", item.id),
    });
  }
}

/** Locate reusable agenda prompts alongside records, by identity even for identical titles.
 * @param editor - Active workspace.
 * @param groups - Ordered matches.
 * @param phrase - Normalized input.
 */
function templates(editor: Editor, groups: Choice[][], phrase: string): void {
  for (const item of editor.drafts.data.workflows?.sessionbook?.templates ?? []) {
    const score = rank(item.title, phrase);
    if (item.archived || score < 0) continue;
    groups[score].push({
      id: item.id,
      title: item.title,
      detail: [text("sbTemplate"), item.category].filter(Boolean).join(" · "),
      run: () => catalogue(editor, item.id),
    });
  }
}
