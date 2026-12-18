/** @file Show one topic or the combined view without changing record ownership. */
import { mentionText } from "./mention-data";
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { click, element, run } from "./elements";
import { glyph } from "./symbol";
import { topicColors } from "./topic-colors";
import { label, text } from "./labels";

/** Current name and visual cue for an immutable identity. */
type Topic = Workspace["topics"][number];
/** A navigable meeting or task, including its only owner. */
type Row = { id: string; topicId: string; title: string };

/**
 * Include the archive state in the text, even when color cues are unavailable.
 * @param topic - Record from the current revision.
 * @returns The accessible name for this topic.
 */
function title(topic: Topic): string {
  return topic.archived ? text("topicArchived", { title: topic.title }) : topic.title;
}

/**
 * Bind a reversible change to the original topic ID and redraw after success.
 * @param editor - Current tab.
 * @param topic - Selected filter, never the translated display name.
 * @param index - Position in the complete list including archived records.
 */
function settings(editor: Editor, topic: Topic, index: number): void {
  const area = element<HTMLDetailsElement>("topic-settings");
  area.hidden = false;
  const color = element<HTMLInputElement>("topic-color");
  color.value = topic.color ?? "#007AFF";
  element("topic-color-value").textContent = color.value.toUpperCase();
  const topicId = topic.id;
  /** Reopen the selected topic. @param focus - Control to restore after a successful change. */
  function redraw(focus = "topic-name"): void {
    editor.paint();
    element<HTMLDetailsElement>("topic-settings").open = true;
    const selected = element("topic-swatches").querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (focus === "topic-swatches" && selected) selected.focus();
    else element(focus).focus();
  }
  /** Update one attribute on the bound topic.
   * @param field - Changed attribute.
   * @param value - Replacement value.
   * @param focus - Control to resume after a redraw.
   */
  async function change(field: string, value: unknown, focus?: string): Promise<void> {
    await editor.drafts.commit({ kind: "manageTopic", edit: { topicId, field, value } });
    redraw(focus);
  }
  element<HTMLInputElement>("topic-name").value = topic.originalTitle ?? topic.title;
  editor.drafts.bind(
    "topic-rename",
    topicId,
    (fields) => ({
      kind: "manageTopic",
      edit: { topicId, field: "title", value: fields["topic-name"] },
    }),
    () => {},
    redraw,
  );
  element<HTMLButtonElement>("topic-up").disabled = index === 0;
  element<HTMLButtonElement>("topic-down").disabled = index === editor.drafts.data.topics.length - 1;
  click("topic-up", () => change("position", index - 1));
  click("topic-down", () => change("position", index + 1));
  topicColors(element("topic-swatches"), color.value, (value) =>
    change("color", value, "topic-swatches"),
  );
  color.onchange = () =>
    run(async () => {
      try {
        await change("color", color.value, "topic-color");
      } finally {
        color.value = topic.color ?? "#007AFF";
      }
    });
  label(element("topic-archive"), topic.archived ? "topicUnarchive" : "topicArchive");
  click("topic-archive", () => change("archived", !topic.archived));
}

/**
 * Restore filters and bind creation separately from the settings of the selected topic.
 * @param editor - Active workspace.
 */
function creation(editor: Editor): void {
  const { data } = editor.drafts;
  const trigger = element("topic-new");
  const form = element("topic-form");
  const name = element<HTMLInputElement>("topic");
  name.placeholder = text("topicName");
  trigger.hidden = !data.writable || !data.topics.length;
  /** Keep restored drafts visible after refresh. @param visible - Is the field expanded? */
  function show(visible: boolean): void {
    form.hidden = !visible;
    trigger.setAttribute("aria-expanded", String(visible));
  }
  show(data.writable && (!data.topics.length || !!name.value));
  trigger.onclick = () => {
    show(form.hidden);
    if (!form.hidden) name.focus();
  };
}

/** Bind the topic filter and drafts. @param editor - Active workspace. */
export function topics(editor: Editor): void {
  const data = editor.drafts.data;
  const choose = element<HTMLSelectElement>("topics");
  choose.add(new Option(text("allTopics"), "*"));
  for (const topic of data.topics) choose.add(new Option(title(topic), topic.id));
  choose.value = editor.topic;
  choose.onchange = () => {
    const id = choose.value;
    choose.value = editor.topic;
    editor.filterTopic(id);
  };
  element("topic-selector").hidden = !data.topics.length;
  choose.title = text("filterTopics");
  element("navigation").hidden = !data.topics.length;
  const index = data.topics.findIndex((t) => t.id === editor.topic);
  if (index >= 0 && data.writable) settings(editor, data.topics[index], index);
  element("topic-archived").hidden = !data.topics[index]?.archived;
  element("topic-collision").hidden = !data.topics[index]?.originalTitle;
  editor.drafts.bind(
    "topic-form",
    "",
    (v) => ({ kind: "topic", title: v.topic }),
    (saved) => {
      editor.topic = saved.topics.at(-1)!.id;
      editor.selected = "";
      editor.view = "new-meeting";
    },
    () => editor.paint(),
  );
  creation(editor);
}

/**
 * A combined view has no implicit owner. Keep its explicit choice in the form draft.
 * @param editor - Editor creating the new item.
 * @param kind - Form containing the destination.
 */
export function destinationField(editor: Editor, kind: "meeting" | "task"): void {
  if (editor.topic !== "*") return;
  element(kind + "-destination-field").hidden = false;
  const field = element<HTMLSelectElement>(kind + "-destination");
  field.required = true;
  for (const topic of editor.drafts.data.topics)
    if (!topic.archived) field.add(new Option(topic.title, topic.id));
}

/**
 * Resolve a task or meeting once. Agenda references do not own additional list entries.
 * @param area - Navigation list.
 * @param editor - Current editor.
 * @param view - Destination type.
 * @param row - Stable target and title.
 * @param owner - Current topic data shown only for the combined view.
 */
function entry(
  area: HTMLElement,
  editor: Editor,
  view: "action" | "meeting",
  row: Row,
  owner: Topic,
): void {
  const button = document.createElement("button");
  button.dataset.id = row.id;
  button.textContent = mentionText(editor.drafts.data, row.title);
  if (view === "meeting") button.prepend(glyph("M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6m-6 4h4"));
  if (row.id === editor.selected) button.setAttribute("aria-current", "true");
  if (editor.topic === "*") {
    button.className = "owned";
    button.style.borderInlineStartColor = owner.color ?? "#007AFF";
    const badge = document.createElement("span");
    badge.textContent = title(owner);
    button.append(badge);
  }
  button.onclick = () => editor.openRecord(view, row.id);
  area.append(button);
}

/**
 * Render one bounded page of work so a large repository remains usable while searching.
 * @param editor - Current workspace editor.
 * @param view - Entity type to navigate.
 */
function list(editor: Editor, view: "action" | "meeting"): void {
  const data = editor.drafts.data;
  const area = element(view === "action" ? "actions" : "meetings");
  const owners = new Map(data.topics.map((t) => [t.id, t]));
  const rows = (
    view === "action"
      ? data.tasks.filter((t) => !data.workflows || !["completed", "not_relevant"].includes(t.status))
      : data.meetings
  ).filter((row) =>
    editor.topic === "*" ? !owners.get(row.topicId)?.archived : row.topicId === editor.topic,
  );
  if (view === "action") element("task-count").textContent = String(rows.length);
  let offset = 0;
  const more = document.createElement("button");
  label(more, "topicMore");
  /** Append the next page without disturbing the current editor or scroll position. */
  function append(): void {
    more.remove();
    const page = rows.slice(offset, offset + 50);
    for (const row of page) entry(area, editor, view, row, owners.get(row.topicId)!);
    offset += page.length;
    if (offset < rows.length) area.append(more);
  }
  more.onclick = append;
  append();
}

/**
 * Show saved work even after archival, with no route to create work in archived topics.
 * @param editor - Current editor.
 */
export function navigation(editor: Editor): void {
  const canAdd = editor.drafts.data.writable && Boolean(editor.destination());
  for (const view of ["new-meeting", "new-task"] as const) {
    element(view).hidden = !canAdd;
    element(view).onclick = () => editor.show(view);
  }
  list(editor, "meeting");
  list(editor, "action");
}
