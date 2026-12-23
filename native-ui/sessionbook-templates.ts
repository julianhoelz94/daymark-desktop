/** @file A meeting-independent catalogue, plus explicit choices for a new agenda point. */
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { element } from "./elements";
import { command } from "./features";
import { calendarDay, text } from "./labels";
import { button, commit, field, panel, type Template } from "./sessionbook-common";

/**
 * Render one immutable summary using inert text, including line breaks.
 * @param parent - Catalogue row or cited point.
 * @param item - Version to display.
 */
export function wording(
  parent: HTMLElement,
  item: Pick<Template, "title" | "version" | "category" | "guidance">,
): void {
  const header = document.createElement("strong");
  header.textContent = [
    text("sbTemplate"),
    item.category,
    item.title,
    text("sbVersion", { number: item.version }),
  ]
    .filter(Boolean)
    .join(" · ");
  const guide = document.createElement("div");
  guide.textContent = item.guidance;
  guide.className = "session-guide";
  parent.append(header, guide);
}

/**
 * Use the ordinary draft manager for edits and concurrent changes to the chosen template.
 * @param editor - Current repository.
 * @param item - Existing template or a new one.
 */
function edit(editor: Editor, item?: Template): void {
  const box = panel(item ? "sbEdit" : "sbAdd");
  const owner = item?.id ?? editor.drafts.data.repositoryId;
  const form = document.createElement("form");
  form.id = "template-fields";
  box.append(form);
  const title = field(form, "template-title", "sbTitle", "input");
  title.value = item?.title ?? "";
  title.required = true;
  const category = field(form, "template-category", "sbCategory", "input");
  category.value = item?.category ?? "";
  const guide = field(form, "template-guidance", "sbGuide", "textarea");
  guide.value = item?.guidance ?? "";
  guide.required = true;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = text(item?.archived ? "sbCopy" : "sbSave");
  submit.id = "save-template";
  const cancel = command(text("sbCancel"), () => {
    editor.drafts.discard(form.id, owner);
    box.close();
  });
  form.append(submit, cancel);
  let acknowledged = false;
  editor.drafts.bind(
    form.id,
    owner,
    (v) => ({
      kind: "workflow",
      feature: "sessionbook",
      edit: {
        kind: "template",
        templateId: item?.archived ? undefined : item?.id,
        title: v[title.id],
        category: v[category.id],
        guidance: v[guide.id],
      },
    }),
    () => {
      acknowledged = true;
    },
    () => {
      editor.paint("templates");
      const updated = editor.drafts.data.workflows!.sessionbook!.templates.find((t) => t.id === owner);
      if (acknowledged) catalogue(editor);
      else if (item && !updated) edit(editor, { ...item, archived: true });
      else edit(editor, updated);
    },
  );
  title.focus();
}

/**
 * Show ordered active entries and a distinct read-only archive.
 * @param editor - Repository independent of the selected meeting.
 * @param selected - Optional matching active template ID.
 */
export function catalogue(editor: Editor, selected?: string): void {
  const data = editor.drafts.data;
  const entries = data.workflows!.sessionbook!.templates;
  const box = panel("sbTemplates");
  /** Replace the catalogue with one editable version. @param item - Existing template when editing. */
  const start = (item?: Template) => {
    box.close();
    edit(editor, item);
  };
  if (data.writable) box.append(button("new-template", text("sbAdd"), () => start()));
  const active = entries.filter((t) => !t.archived);
  if (!active.length) box.append(text("sbEmpty"));
  const archived = document.createElement("details");
  const heading = document.createElement("summary");
  heading.textContent = text("sbArchived");
  archived.append(heading);
  entries.forEach((item, index) => {
    const row = document.createElement("section");
    row.className = "session-template";
    wording(row, item);
    if (selected === item.id) {
      row.tabIndex = -1;
      row.classList.add("template-match");
    }
    if (data.writable && !item.archived) {
      /** Change a single saved entry. @param kind - Operation type. @param direction - Neighbour to swap. */
      const change = (kind: string, direction?: string) =>
        commit(editor, box, { kind, templateId: item.id, direction }, () => {
          editor.paint("templates");
          catalogue(editor);
        });
      row.append(button("edit-template-" + item.id, text("sbEdit"), () => start(item)));
      if (index > 0) row.append(command(text("topicUp"), () => change("moveTemplate", "up")));
      if (index + 1 < active.length)
        row.append(command(text("topicDown"), () => change("moveTemplate", "down")));
      row.append(command(text("sbArchive"), () => change("archive")));
    }
    if (data.writable && item.archived && editor.drafts.hasDraft("template-fields", item.id))
      row.append(command(text("sbResume"), () => start(item)));
    (item.archived ? archived : box).append(row);
  });
  if (active.length < entries.length) box.append(archived);
  box.querySelector<HTMLElement>(".template-match")?.focus();
  if (!selected) box.querySelector<HTMLButtonElement>("#new-template")?.focus();
}

/**
 * A recurring task stays open while any active occurrence remains actionable.
 * @param data - Live records.
 * @returns First open occurrence by task for context.
 */
export function openTasks(data: Workspace): Map<string, Workspace["occurrences"][number]> {
  const open = new Map<string, Workspace["occurrences"][number]>();
  for (const item of data.occurrences) {
    if (item.status !== "completed" && item.status !== "not_relevant" && !open.has(item.taskId))
      open.set(item.taskId, item);
  }
  return open;
}

/**
 * Collect live choices only after the user requests them, using the meeting's current topic.
 * @param data - Committed snapshot.
 * @param meetingId - Current meeting.
 * @returns Distinguishable, explicitly typed suggestions.
 */
function choices(data: Workspace, meetingId: string) {
  const owner = data.meetings.find((m) => m.id === meetingId)!.topicId;
  const topic = data.topics.find((t) => t.id === owner)!;
  const open = openTasks(data);
  const tasks = data.tasks
    .filter((t) => t.topicId === owner && open.has(t.id))
    .map((t) => {
      const day = open.get(t.id)!.due;
      return {
        name: [text("sbTask"), t.title, topic.title, day && calendarDay(day), t.id.slice(0, 8)],
        key: "taskId",
        id: t.id,
      };
    });
  const templates = data
    .workflows!.sessionbook!.templates.filter((t) => !t.archived)
    .map((t) => ({
      name: [text("sbTemplate"), t.title, t.category, t.guidance, t.id.slice(0, 8)],
      key: "templateId",
      id: t.id,
    }));
  return [...tasks, ...templates];
}

/**
 * Explicit acceptance is the only write. Tab, Shift+Tab and Enter use ordinary native buttons.
 * @param editor - Current meeting editor.
 */
function suggest(editor: Editor): void {
  const meetingId = editor.selected;
  const box = panel("sbUse");
  const query = field(box, "suggest-query", "sbPrompt", "input");
  query.type = "search";
  const list = document.createElement("div");
  list.className = "session-list";
  box.append(list);
  const rows = choices(editor.drafts.data, meetingId);
  /** Replace the list without committing or replacing manually typed content. */
  const search = () => {
    list.replaceChildren();
    const filter = query.value.trim().normalize().toLocaleLowerCase();
    for (const row of rows) {
      const name = row.name.filter(Boolean).join(" · ");
      if (!name.normalize().toLocaleLowerCase().includes(filter)) continue;
      const add = button("suggest-" + row.id, name, () => {
        commit(editor, box, { kind: "suggest", meetingId, [row.key]: row.id }, (result) => {
          const point = result.points.filter((p) => p.meetingId === meetingId).at(-1)!;
          editor.writing = "add-reply-" + point.id;
          editor.paint(editor.writing);
        });
      });
      add.className = "session-" + row.key;
      list.append(add);
    }
    if (!list.childElementCount) list.append(text("sbNone"));
  };
  query.oninput = search;
  query.onkeydown = (event) => {
    if (event.key === "ArrowDown") list.querySelector("button")?.focus();
  };
  search();
  query.focus();
}

/**
 * Avoid overwriting a manually composed point or an existing task selection.
 * @param editor - Active meeting editor.
 */
export function suggestions(editor: Editor): void {
  const line = element<HTMLTextAreaElement>("add-point");
  const form = line.form!;
  const open = button("suggest-point", text("sbUse"), () => suggest(editor));
  /** Prevent a selection from replacing a manual draft. */
  const refresh = () => {
    open.disabled = !!line.value || !!element<HTMLSelectElement>("agenda-task")?.value;
  };
  form.addEventListener("input", refresh);
  refresh();
  line.after(open);
}
