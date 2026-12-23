/** @file Review an idea in place, keeping the source draft independent of the filing transaction. */
import type { Workspace } from "./bridge";
import { status } from "./elements";
import type { Idea, InboxSession, Target } from "./inbox-write";
import { shortcuts } from "./inbox-shortcut";
import { dateTime, text } from "./labels";
import { mentionText, renderMentions } from "./mention";
import { glyph } from "./symbol";
import { openBeside } from "./tabs";
import { button, node } from "./week-controls";

/** Resolve the record by type and stable ID. Titles are display values only.
 * @param data - Live local state.
 * @param kind - Typed identity from the Inbox entry.
 * @param id - Stable local record ID.
 * @returns Resolved record, if available.
 */
function find(data: Workspace, kind: Target | null, id: string | null) {
  const records =
    kind === "task" ? data.tasks : kind === "meeting" ? data.meetings : data.workflows?.resources?.items;
  return records?.find((record) => record.id === id);
}

/** Only an active source in a live topic can support a new relationship.
 * @param data - Latest committed snapshot.
 * @param idea - Entry currently in review.
 * @returns Source and preferred topic.
 */
function source(data: Workspace, idea: Idea) {
  const record = find(data, idea.originKind, idea.originId);
  if (record && data.topics.some((t) => t.id === record.topicId && !t.archived)) return record;
}

/** One expanded entry at a time keeps keyboard traversal short with a large Inbox. */
class List {
  private filed = false;
  private limit = 16;
  private selected?: string;
  private undo?: number;
  private content = node("div", "", "inbox-content");
  private notice = node("small", "", "inbox-notice");

  /** Show the shortcut controls and a live region once.
   * @param panel - Private, repository-bound review.
   */
  constructor(private panel: InboxSession) {
    const settings = node("details", "", "inbox-settings");
    settings.append(node("summary", text("inboxShortcut")));
    if (panel.editor.drafts.data.writable) shortcuts(settings);
    else settings.hidden = true;
    this.notice.setAttribute("role", "status");
    panel.host.append(settings, this.notice, this.content);
  }

  /** Keep filed items accessible for navigation without treating them as pending.
   * @param id - Optional entry requested by a backlink or filing.
   */
  show(id?: string): void {
    const { editor } = this.panel;
    const items = editor.drafts.data.workflows!.inbox!.items;
    const current = items.find((idea) => idea.id === id);

    if (current) this.filed = !!current.filedId;
    const pending = items.filter((idea) => !idea.filedId);
    const archived = items.filter((idea) => idea.filedId);
    const active = this.filed ? archived : pending;
    const rows = node("div", "", "inbox-items");
    this.content.replaceChildren(this.groups(pending.length, archived.length), rows);
    const first = id ? current : active[0];
    this.selected = first?.id;
    if (!first) {
      rows.append(node("p", text(id ? "inboxUnavailable" : "inboxNoItems"), "inbox-empty"));
      this.content.querySelector<HTMLButtonElement>('[aria-pressed="true"]')!.focus();
      return;
    }
    this.limit = Math.max(this.limit, active.indexOf(first) + 1);
    for (const entry of active.slice(0, this.limit)) rows.append(this.card(entry));
    if (active.length > this.limit) {
      const more = button(
        text("inboxOlder"),
        () => {
          const next = active[this.limit];
          this.limit += 16;
          this.show(next.id);
        },
        "inbox-more",
      );
      rows.append(more);
    }
    const target =
      rows.querySelector<HTMLElement>(".inbox-options button:enabled") ??
      document.getElementById("inbox-entry-" + first.id)!;
    target.focus();
  }

  /** Filter only this local projection.
   * @param open - Number still to file.
   * @param filed - Number already filed.
   * @returns Keyboard buttons for both groups.
   */
  private groups(open: number, filed: number): HTMLElement {
    const row = node("div", "", "inbox-groups");
    for (const showFiled of [false, true]) {
      const label = text(showFiled ? "inboxFiledItems" : "inboxOpenItems");
      const control = button(
        label,
        () => {
          this.filed = showFiled;
          this.limit = 16;
          this.show();
        },
        showFiled ? "inbox-filed" : "inbox-pending",
      );
      control.append(node("span", String(showFiled ? filed : open)));
      control.setAttribute("aria-pressed", String(this.filed === showFiled));
      row.append(control);
    }
    return row;
  }

  /** Render an idea without interpreting any captured text as markup.
   * @param item - Committed entry.
   * @returns One compact header and optional full detail.
   */
  private card(item: Idea): HTMLElement {
    const { editor } = this.panel;
    const data = editor.drafts.data;
    const selected = item.id === this.selected;
    const card = node("article");
    const heading = button("", () => this.show(item.id), "inbox-entry-" + item.id);
    heading.setAttribute("aria-expanded", String(selected));
    heading.className = "inbox-entry";
    const label = selected ? text("inboxBody") : mentionText(data, item.body).slice(0, 120);
    heading.append(node("span", label), node("time", dateTime(item.createdMs)));
    card.append(heading);
    if (!selected) return card;
    const body = node("div", "", "inbox-idea");
    body.id = "inbox-body-" + item.id;
    renderMentions(editor, body, item.body);
    card.append(body);
    const record = source(data, item);
    if (item.originId) {
      const title = record
        ? text("inboxOrigin", { source: mentionText(data, record.title) })
        : text("inboxMissingOrigin");
      card.append(node("small", title, "inbox-origin"));
    }
    if (item.filedId) this.result(card, item);
    else if (data.writable) this.options(card, item, record?.topicId);
    return card;
  }

  /** Make the selected destination explicit for each possible transaction.
   * @param card - Active entry.
   * @param item - Still-unfiled idea.
   * @param initial - Live source topic if available.
   */
  private options(card: HTMLElement, item: Idea, initial?: string): void {
    const { editor } = this.panel;
    const topics = editor.drafts.data.topics.filter((t) => !t.archived);
    if (!topics.length) {
      card.append(node("p", text("inboxAddTopic")));
      return;
    }
    const topic = node("select");
    topic.id = "inbox-topic-" + item.id;
    for (const row of topics) topic.add(new Option(row.title, row.id));
    topic.value = initial || editor.destination() || topics[0].id;
    const label = node("label", text("inboxTopic"), "inbox-destination");
    label.htmlFor = topic.id;
    label.append(topic);
    const actions = node("div", "", "inbox-options");
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", text("inboxFile"));
    for (const [as, title] of [
      ["follow", "inboxFollow"],
      ["note", "inboxNote"],
      ["task", "inboxTask"],
      ["resource", "inboxResource"],
    ] as const) {
      const control = button(
        text(title),
        () => {
          void this.panel.commit({ kind: "file", id: item.id, as, topicId: topic.value }, (revision) => {
            this.undo = revision;
            this.notice.textContent = "";
            this.show(item.id);
          });
        },
        "inbox-" + as + "-" + item.id,
      );
      if (as === "follow") {
        control.disabled = !initial || item.originKind === "resource";
        control.prepend(glyph("M4 5v10h15m-5-5 5 5-5 5"));
      }
      actions.append(control);
    }
    card.append(label, actions);
  }

  /** Offer immediate undo only for this exact acknowledged filing and its still-current target.
   * @param item - Newly filed entry.
   * @returns Its own revision if it can still be reversed here.
   */
  private reversible(item: Idea): number | undefined {
    const { revision, workflows, writable } = this.panel.editor.drafts.data;
    const history = workflows?.timeline;
    if (!writable || this.undo !== revision || !history) return;
    const event = history.events.find((row) => row.revision === revision);
    if (
      event?.action === "inbox.file" &&
      event.target === item.filedId &&
      !event.undone &&
      (!history.device || event.device === history.device)
    )
      return revision;
  }

  /** Display a stable navigation target and a narrowly scoped single-action undo.
   * @param card - Active entry.
   * @param item - Filed idea.
   */
  private result(card: HTMLElement, item: Idea): void {
    const { editor, host } = this.panel;
    const data = editor.drafts.data;
    const target = find(data, item.filedKind, item.filedId);
    const caption = target
      ? text("inboxFiled", { name: mentionText(data, target.title) })
      : text("inboxUnavailable");
    card.append(node("small", caption, "inbox-result"));
    const actions = node("div", "", "inbox-options");
    const beside = button(
      text("inboxBeside"),
      () => {
        if (openBeside(editor, item.filedKind!, item.filedId!)) host.close();
        else status(text("inboxUnavailable"), true);
      },
      "inbox-beside-" + item.id,
    );
    beside.disabled = !target;
    actions.append(beside);
    const revision = this.reversible(item);
    if (revision !== undefined) {
      actions.append(
        button(
          text("inboxUndo"),
          () => {
            void this.panel.commit({ kind: "undo", revision }, (saved) => {
              this.undo = undefined;
              this.notice.textContent = saved ? text("inboxRevert") : "";
              this.show(item.id);
            });
          },
          "inbox-undo-" + item.id,
        ),
      );
    }
    card.append(actions);
  }
}

/** Show the pending list or the precise linked entry.
 * @param panel - Bound workspace and modal.
 * @param id - Optional linked identity.
 */
export function browse(panel: InboxSession, id?: string): void {
  new List(panel).show(id);
}
