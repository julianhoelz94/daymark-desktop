/** @file Text-only previews, searchable resource metadata and independent attachment actions. */
import { backlinks, mentionText, renderMentions } from "./mention";
import { send } from "./bridge";
import { command } from "./features";
import { text } from "./labels";
import { node } from "./week-controls";
import { copyClipboard } from "./resources-clipboard";
import { kinds, literal } from "./resources-format";
import type { Panel, ResourceItem, ResourceTarget } from "./resources";

/**
 * Resolve references by their saved identities even when titles collide.
 * @param panel - Current picker.
 * @param target - Task, meeting or meeting note.
 * @returns Label for the exact saved owner.
 */
function owner(panel: Panel, target: ResourceTarget): string {
  const data = panel.editor.drafts.data;
  const source = target.kind === "task" ? data.tasks : data.meetings;
  const title = source.find((item) => item.id === target.id)!.title;
  return target.kind === "note" ? text("resNoteLabel", { title }) : title;
}

/**
 * Jump to each referring owner, preserving drafts through standard editor navigation.
 * @param panel - Open picker.
 * @param item - Logical resource identity.
 * @param row - Item details.
 */
function references(panel: Panel, item: ResourceItem, row: HTMLElement): void {
  const links = panel.data.links.filter((link) => link.resourceId === item.id);
  if (!links.length) return;
  const used = node("div", text("resUsage"), "resources-used");
  for (const link of links) {
    used.append(
      command(owner(panel, link), () => {
        panel.host.close();
        panel.editor.openRecord(
          link.kind === "task" ? "action" : "meeting",
          link.id,
          link.kind === "note" ? "note-body" : undefined,
        );
      }),
    );
  }
  row.append(used);
}

/**
 * Link or unlink a single exact owner without touching other associations.
 * @param panel - Open attachment picker.
 * @param item - Resource shown in the row.
 * @param target - Selected owner.
 * @returns Command for this association.
 */
function linkButton(panel: Panel, item: ResourceItem, target: ResourceTarget): HTMLButtonElement {
  const linked = panel.data.links.some(
    (link) => link.resourceId === item.id && target.id === link.id && target.kind === link.kind,
  );
  const edit = { kind: linked ? "unlink" : "link", resourceId: item.id, target };
  return command(text(linked ? "resUnlink" : "resLink"), () =>
    panel.action(() => panel.write(edit, text(linked ? "resDetached" : "resLinked"))),
  );
}

/**
 * Change display metadata independently of the payload and original filename.
 * @param panel - Current picker.
 * @param item - Saved metadata.
 * @param heading - Current title.
 * @returns Keyboard-operable rename command.
 */
function rename(panel: Panel, item: ResourceItem, heading: HTMLElement): HTMLButtonElement {
  return command(text("resRename"), () => {
    const field = node("input");
    field.value = item.title;
    field.setAttribute("aria-label", text("resTitle"));
    field.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        field.replaceWith(heading);
      }
      if (event.key === "Enter")
        panel.action(async () => {
          const title = field.value.trim();
          if (!title || Array.from(title).length > 255) throw Error("resInvalidName");
          await panel.write({ kind: "rename", resourceId: item.id, title }, text("resRenamed"));
        });
    };
    heading.replaceWith(field);
    field.select();
  });
}

/**
 * Fetch a verified payload for this exact logical resource.
 * @param item - Reviewed identifier and digest.
 * @returns Base64 for the original bytes.
 */
async function payload(item: ResourceItem): Promise<string> {
  return (await send({ kind: "resource", command: { resourceId: item.id, hash: item.hash } })).payload;
}

/**
 * Provide a literal preview before any external navigation, and byte export for binaries.
 * @param panel - Current picker.
 * @param item - Saved resource.
 * @param row - Host for requested preview.
 * @returns Preview or local save action.
 */
function inspect(panel: Panel, item: ResourceItem, row: HTMLElement): HTMLButtonElement {
  const request = { resourceId: item.id, hash: item.hash };
  if (item.kind === "file" || item.kind === "image") {
    return command(text("resSave"), () =>
      panel.action(async () =>
        text((await send({ kind: "saveResource", command: request })) ? "resSaved" : "resCancelled"),
      ),
    );
  }
  return command(text("resPreview"), () =>
    panel.action(async () => {
      const opened = row.querySelector(".resources-preview");
      if (opened) {
        opened.remove();
        return;
      }
      const preview = node("div", "", "resources-preview");
      const body = literal(await payload(item));
      const content = node("pre", body);
      if (item.kind === "snippet") renderMentions(panel.editor, content, body);
      preview.append(content);
      if (item.kind === "bookmark")
        preview.append(
          command(text("resOpen"), () =>
            panel.action(async () => {
              await send({ kind: "openBookmark", command: request });
            }),
          ),
        );
      row.append(preview);
    }),
  );
}

/**
 * Render one independent entry. Only the owning host can read or export content.
 * @param panel - Picker with the active workspace.
 * @param item - Saved metadata.
 * @returns Row for one logical resource.
 */
function entry(panel: Panel, item: ResourceItem): HTMLElement {
  const row = node("article", "", "resources-item");
  row.dataset.id = item.id;
  if (panel.focusId === item.id) row.tabIndex = -1;
  const data = panel.editor.drafts.data;
  const name = node("strong", mentionText(data, item.title));
  const topic = data.topics.find((topic) => topic.id === item.topicId)!;
  const info = [text(kinds[item.kind]), topic.title, item.filename, text("resSize", { size: item.size })]
    .filter(Boolean)
    .join(" · ");
  row.append(name, node("small", info));
  const tools = node("div", "", "resources-actions");
  if (data.writable) {
    tools.append(
      command(text("resCopy"), () =>
        panel.action(async () => {
          await copyClipboard(item, payload(item));
          return text("resDone");
        }),
      ),
      inspect(panel, item, row),
    );
    if (!topic.archived) {
      tools.append(rename(panel, item, name));
      if (panel.target) tools.prepend(linkButton(panel, item, panel.target));
    }
    row.append(tools);
  }
  references(panel, item, row);
  if (data.schemaVersion >= 5) backlinks(panel.editor, row, "resource", item.id);
  return row;
}

/**
 * Reveal at most fifty rows at once without silently truncating the library.
 * @param panel - Open modal.
 * @param list - List container.
 * @param items - Items matching current search.
 */
function render(panel: Panel, list: HTMLElement, items: ResourceItem[]): void {
  list.replaceChildren();
  if (!items.length) list.append(node("p", text("resEmpty")));
  const more = command(text("resMore"), () => next());
  let offset = 0;
  /** Append the next local page without reading attachments. */
  function next(): void {
    more.remove();
    for (const item of items.slice(offset, offset + 50)) list.append(entry(panel, item));
    offset += 50;
    if (offset < items.length) list.append(more);
  }
  next();
}

/**
 * Bound explicit content search and never inspect binary data.
 * @param items - Current topic and kind.
 * @param query - Lowercase literal text.
 * @returns Matching textual resource entries.
 */
async function search(items: ResourceItem[], query: string): Promise<ResourceItem[]> {
  const candidates = items.filter((item) => item.kind !== "image" && item.kind !== "file");
  if (candidates.length > 100 || candidates.reduce((n, item) => n + item.size, 0) > 8 * 1024 * 1024)
    throw Error("resNarrow");
  const result: ResourceItem[] = [];
  for (const item of candidates) {
    if (
      literal(await payload(item))
        .toLowerCase()
        .includes(query)
    )
      result.push(item);
  }
  return result;
}

/**
 * Show a topic collection, or all active topics for an attachment picker.
 * @param panel - Current picker.
 */
export function library(panel: Panel): void {
  const filter = node("div", "", "resources-filter");
  const input = node("input");
  input.type = "search";
  input.placeholder = text("resSearch");
  input.setAttribute("aria-label", input.placeholder);
  const type = node("select");
  type.setAttribute("aria-label", text("resKind"));
  type.add(new Option(text("resAll"), ""));
  for (const [kind, label] of Object.entries(kinds)) type.add(new Option(text(label), kind));
  filter.append(input, type);
  const list = node("div", "", "resources-list");
  if (panel.target)
    panel.host.append(node("strong", text("resLinkLabel", { title: owner(panel, panel.target) })));
  const active = new Set(
    panel.editor.drafts.data.topics.filter((topic) => !topic.archived).map((topic) => topic.id),
  );
  const focused = panel.data.items.find((item) => item.id === panel.focusId);
  const topic =
    focused?.topicId ??
    (panel.target || panel.editor.topic === "*" ? "*" : panel.destination.value || panel.editor.topic);
  const items = panel.data.items
    .filter((item) => (topic === "*" ? active.has(item.topicId) : item.topicId === topic))
    .reverse();
  if (focused) items.unshift(...items.splice(items.indexOf(focused), 1));
  /** Narrow before any optional content read. @returns Candidates in the current filter. */
  const candidates = () => items.filter((item) => !type.value || item.kind === type.value);
  /** Search metadata without ever fetching payloads. */
  const refresh = (): void => {
    const query = input.value.toLowerCase();
    render(
      panel,
      list,
      candidates().filter((item) =>
        [item.title, item.filename].some((name) => name?.toLowerCase().includes(query)),
      ),
    );
  };
  if (panel.editor.drafts.data.writable)
    filter.append(
      command(text("resDeep"), () =>
        panel.action(async () => {
          render(panel, list, await search(candidates(), input.value.toLowerCase()));
        }),
      ),
    );
  input.oninput = refresh;
  type.onchange = refresh;
  panel.host.append(filter, list);
  refresh();
}
