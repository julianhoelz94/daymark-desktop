/** @file Text-only reference views. Only the primary pane mounts editable controls. */
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { calendarDay, text } from "./labels";
import type { LayoutCommand } from "./layout";
import { mentionText } from "./mention-data";
import { openResource } from "./resources";
import { kinds } from "./resources-format";
import { caption, tabIcon, type TabView } from "./tab-view";
import { node, statuses } from "./week-controls";
import { projection } from "./layout-projection";

/**
 * Render one meeting with its replies, note and decision in reading order.
 * @param data - Shared committed revision.
 * @param tab - Suspended meeting.
 * @param host - Reference body.
 */
function meeting(data: Workspace, tab: TabView, host: HTMLElement): void {
  const owner = data.meetings.find((row) => row.id === tab.selected);
  if (!owner) return;
  if (owner.day) host.append(node("small", calendarDay(owner.day)));
  const points = data.points.filter((item) => item.meetingId === owner.id);
  const own = new Set(points.map((row) => row.id));
  const replies = new Map<string, HTMLElement[]>();
  for (const reply of data.replies) {
    if (!own.has(reply.pointId)) continue;
    const row = node("p", mentionText(data, reply.text));
    if (reply.id === tab.companion?.id) row.className = "layout-highlight";
    const list = replies.get(reply.pointId) ?? [];
    list.push(row);
    replies.set(reply.pointId, list);
  }
  for (const point of points) {
    const row = node("h4", mentionText(data, point.text));
    if (point.id === tab.companion?.id) row.className = "layout-highlight";
    host.append(row, ...(replies.get(point.id) ?? []));
  }
  if (owner.note) host.append(node("h4", text("meetingNote")), node("p", mentionText(data, owner.note)));
  if (owner.decision)
    host.append(node("h4", text("meetingDecision")), node("p", mentionText(data, owner.decision)));
}

/**
 * Keep each instance's plans and deadline independent.
 * @param data - Current repository revision.
 * @param tab - Action or occurrence.
 * @param host - Reference body.
 */
function action(data: Workspace, tab: TabView, host: HTMLElement): void {
  const task = data.tasks.find((row) => row.id === tab.selected);
  if (!task) return;
  const items = data.occurrences.filter((row) => row.taskId === task.id);
  const instance = tab.calendar.occurrence
    ? items.find((row) => row.id === tab.calendar.occurrence)
    : items[0];
  if (tab.companion?.kind === "occurrence" && !instance) {
    host.append(node("p", text("layoutMissing")));
    return;
  }
  host.append(node("span", text(statuses[instance?.status ?? task.status]), "layout-status"));
  if (instance?.planned.length)
    host.append(node("p", text("weekAlso", { days: instance.planned.map(calendarDay).join(", ") })));
  if (instance?.due) host.append(node("p", text("weekDueDate", { day: calendarDay(instance.due) })));
  const links = new Set(data.links.filter((row) => row.taskId === task.id).map((row) => row.meetingId));
  for (const origin of data.meetings.filter((row) => links.has(row.id)))
    host.append(node("h4", mentionText(data, origin.title)));
}

/**
 * Show metadata only until a deliberate resource open.
 * @param editor - Active workspace.
 * @param tab - Referenced item or ordinary document.
 * @param host - Text-only preview.
 */
function content(editor: Editor, tab: TabView, host: HTMLElement): void {
  const data = editor.drafts.data;
  if (tab.companion?.kind === "resource") {
    const resource = data.workflows?.resources?.items.find((row) => row.id === tab.companion?.id);
    if (!resource) return;
    const open = node("button", text("layoutResource"));
    open.type = "button";
    open.onclick = () => openResource(editor, resource.id, true);
    host.append(node("p", text(kinds[resource.kind])), open);
  } else if (tab.view === "meeting") meeting(data, tab, host);
  else if (tab.view === "action") action(data, tab, host);
  else projection(data, tab, host);
}

/**
 * Create a compact text-equivalent keyboard control.
 * @param action - Pane operation.
 * @param perform - Dispatch to the live tab collection.
 * @returns Named icon button.
 */
function control(
  action: "swap" | "close",
  perform: (action: LayoutCommand) => boolean,
): HTMLButtonElement {
  const button = node("button");
  button.id = "layout-" + action;
  button.type = "button";
  button.title = text(action === "swap" ? "layoutSwap" : "layoutClose");
  button.setAttribute("aria-label", button.title);
  if (action === "swap") button.setAttribute("aria-keyshortcuts", "F6");
  button.append(tabIcon(action === "swap" ? "tab-swap" : "tab-close"));
  button.onclick = () => perform(action);
  return button;
}

/**
 * Mount a sibling of the editor without replacing the live text area or changing its selection.
 * @param editor - Current host-bound editor.
 * @param others - Background documents in tab order.
 * @param id - Optional secondary tab identifier.
 * @param perform - Swap or dismiss.
 * @param choose - Select a different reference.
 */
export function pane(
  editor: Editor,
  others: TabView[],
  id: string | undefined,
  perform: (action: LayoutCommand) => boolean,
  choose: (id: string) => void,
): void {
  document.getElementById("layout-pane")?.remove();
  const tab = others.find((item) => item.id === id);
  if (!tab) return;
  const data = editor.drafts.data;
  const view = node("section");
  view.id = "layout-pane";
  view.dataset.id = tab.companion?.id ?? tab.selected;
  view.dataset.preserveDraft = "";
  view.setAttribute("aria-label", text("layoutPane"));
  const head = node("header");
  const select = node("select");
  select.setAttribute("aria-label", text("layoutChoose"));
  for (const [index, item] of others.entries()) {
    const option = node("option", text("tabName", { title: caption(editor, item), number: index + 1 }));
    option.value = item.id;
    select.append(option);
  }
  select.value = tab.id;
  select.onchange = () => choose(select.value);
  head.append(select, control("swap", perform), control("close", perform));
  const body = node("div", "", "layout-content");
  body.tabIndex = 0;
  const topic = data.topics.find((item) => item.id === tab.topic)?.title;
  const title = caption(editor, tab);
  const scope = topic ?? text("weekAll");
  body.append(node("small", scope + " · " + text("layoutSaved")), node("h3", title));
  const details = node("div");
  content(editor, tab, details);
  if (!details.childElementCount)
    details.append(node("p", text(title === text("tabUnavailable") ? "layoutMissing" : "layoutEmpty")));
  body.append(details);
  view.append(head, body);
  document.querySelector("main")!.append(view);
  const match = body.querySelector<HTMLElement>(".layout-highlight");
  body.scrollTop = tab.cursor.paneTop ?? match?.offsetTop ?? 0;
  body.onscroll = () => {
    tab.cursor.paneTop = body.scrollTop;
  };
}
