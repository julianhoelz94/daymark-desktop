/** @file Portable per-tab state. Never copy a repository snapshot or a window handle. */
import { mutationId, type DraftState } from "./drafts";
import type { Editor } from "./editor";
import { text } from "./labels";
import { mentionText } from "./mention-data";

/** A position in a text control, including its own scroll offset. */
export interface Cursor {
  field?: string;
  writing?: string;
  actionReply?: string;
  start?: number;
  end?: number;
  direction?: "forward" | "backward" | "none";
  fieldTop?: number;
  pageTop?: number;
  paneTop?: number;
  documentTop?: number;
  asideTop?: number;
  gridTop?: number;
  gridLeft?: number;
  archived?: boolean;
}

/** One independently editable view of the current file, serializable for detachment. */
export interface TabView {
  id: string;
  topic: string;
  selected: string;
  reply: string;
  view: Editor["view"];
  calendar: Editor["calendar"];
  drafts: DraftState;
  cursor: Cursor;
  companion?: { kind: "resource" | "topic" | "point" | "reply" | "occurrence"; id: string };
}

/**
 * Capture the most recent text focus before a toolbar click can steal it.
 * @param node - Active or recently blurred control.
 * @param cursor - Active tab's position.
 */
export function remember(node: EventTarget | null, cursor: Cursor): void {
  if (!(node instanceof HTMLElement) || !node.id || !node.closest(".split, #week, #views")) return;
  const control = node as HTMLInputElement;
  cursor.field = node.id;
  cursor.start = control.selectionStart ?? undefined;
  cursor.end = control.selectionEnd ?? undefined;
  cursor.direction = control.selectionDirection ?? undefined;
  cursor.fieldTop = node.scrollTop;
}

/**
 * Select the same text and calendar column after a redraw.
 * @param cursor - Position in the departing view.
 */
export function restore(cursor: Cursor): void {
  const node = document.getElementById(cursor.field ?? "") as HTMLInputElement | null;
  if (node?.closest(".split, #week, #views") && !node.closest("[hidden]")) {
    node.focus({ preventScroll: true });
    if (node.selectionStart != null && cursor.start !== undefined)
      node.setSelectionRange(cursor.start, cursor.end ?? cursor.start, cursor.direction);
    node.scrollTop = cursor.fieldTop ?? 0;
  }
  const archive = document.querySelector<HTMLInputElement>("#search-archive");
  if (archive && archive.checked !== !!cursor.archived) {
    archive.checked = !!cursor.archived;
    archive.dispatchEvent(new Event("change"));
  }
  const grid = surface();
  if (grid) {
    grid.scrollLeft = cursor.gridLeft ?? 0;
    grid.scrollTop = cursor.gridTop ?? 0;
  }
  const rail = document.querySelector<HTMLElement>(".rail-scroll");
  if (rail) rail.scrollTop = cursor.asideTop ?? 0;
  const detail = document.getElementById("detail");
  if (detail) detail.scrollTop = cursor.documentTop ?? 0;
  if (cursor.pageTop !== undefined) document.documentElement.scrollTop = cursor.pageTop;
}

/** Locate the scroller in the visible board, month or week. @returns The mounted grid if present. */
function surface(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    "#views:not([hidden]) :is(.views-board,.views-scroll), #week-grid",
  );
}

/**
 * Copy the live editor into its tab without sharing mutable input maps.
 * @param editor - Current file and active form bindings.
 * @param tab - Existing tab, omitted when opening a clean second view.
 * @param visible - Whether the current DOM belongs to this editor.
 * @returns A tab free of repository rows.
 */
export function snapshot(editor: Editor, tab?: TabView, visible = true): TabView {
  const cursor = tab?.cursor ?? {};
  if (visible && tab && document.querySelector("#tabs")?.childElementCount) {
    remember(document.activeElement, cursor);
    cursor.writing = editor.writing;
    cursor.actionReply = editor.actionReply;
    // Retain the archive filter. Search text stays out of device checkpoints.
    const archive = document.querySelector<HTMLInputElement>("#search-archive");
    if (archive && !archive.closest("[hidden]")) cursor.archived = archive.checked;
    cursor.pageTop = document.documentElement.scrollTop;
    const grid = surface();
    cursor.gridLeft = grid?.scrollLeft;
    cursor.gridTop = grid?.scrollTop;
    cursor.asideTop = document.querySelector(".rail-scroll")?.scrollTop;
    cursor.documentTop = document.getElementById("detail")?.scrollTop;
  }
  return {
    id: tab?.id ?? mutationId(),
    topic: editor.topic,
    selected: editor.selected,
    reply: editor.reply,
    view: editor.view,
    calendar: { ...editor.calendar },
    drafts: tab ? editor.drafts.snapshot() : { forms: {}, images: {} },
    cursor,
  };
}

/**
 * Restore local edits against the newest saved records. A deleted task cannot be selected.
 * @param editor - Shared live screen.
 * @param tab - Previously retained view.
 */
export function display(editor: Editor, tab: TabView): void {
  const data = editor.drafts.data;
  editor.writing = tab.cursor.writing ?? "";
  editor.actionReply = tab.cursor.actionReply ?? "";
  editor.topic = tab.topic;
  editor.selected = tab.selected;
  editor.reply = tab.reply;
  editor.view = tab.view;
  editor.calendar = { ...tab.calendar };
  if (
    (tab.view === "action" && !data.tasks.some((t) => t.id === tab.selected)) ||
    (tab.view === "meeting" && !data.meetings.some((m) => m.id === tab.selected))
  ) {
    editor.selected = "";
    editor.view = "week";
  }
  editor.drafts.load(tab.drafts);
  // Focusing the default control during paint can synchronously blur another field.
  const cursor = { ...tab.cursor };
  editor.paint();
  restore(cursor);
  Object.assign(tab.cursor, cursor);
}

/** Local outline drawings. No repository field is ever used in an SVG path. */
const paths = {
  document: "M5 3.5h9L19 8v12.5H5z M14 3.5V8h5 M8.5 12h7 M8.5 16h5",
  calendar:
    "M5 5.5h14q2 0 2 2v11q0 2-2 2H5q-2 0-2-2v-11q0-2 2-2z M7.5 3v5 M16.5 3v5 M3 10.5h18 M7 14.5h2 M12 14.5h1.5",
  task: "M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2z M8 12l3 3 5-6",
  "tab-pin": "M8 3h8M9 3v6l-4 5v1h14v-1l-4-5V3M12 15v6",
  "tab-split": "M3 5h18v14H3zM14 5v14",
  "tab-swap": "M3 8h17l-4-4M21 16H4l4 4",
  "tab-close": "M6.5 6.5l11 11 M6.5 17.5l11-11",
  "tab-new": "M5 12h14 M12 5v14",
  "tab-detach": "M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5 M12 12l8.5-8.5 M14 3.5h6.5V10",
  "tab-return": "M8 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-3 M21 3l-11 11 M10 7v7h7",
};

/**
 * Draw a decorative shape beside a native button's accessible name.
 * @param name - Local shape key.
 * @returns Icon excluded from the focus and reading order.
 */
export function tabIcon(name: keyof typeof paths): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

/**
 * Use the current saved title, even when a suspended tab was renamed in another window.
 * @param editor - Current repository owner.
 * @param tab - One active or suspended view.
 * @returns Short visible caption for this item or view.
 */
export function caption(editor: Editor, tab: TabView): string {
  const data = editor.drafts.data;
  if (tab.companion?.kind === "resource")
    return (
      data.workflows?.resources?.items.find((row) => row.id === tab.companion?.id)?.title ??
      text("tabUnavailable")
    );
  if (tab.companion?.kind === "topic")
    return data.topics.find((row) => row.id === tab.topic)?.title ?? text("tabUnavailable");
  const projections = {
    board: "tabBoard",
    today: "tabToday",
    month: "tabMonth",
    goals: "tabGoals",
    review: "tabReview",
  } as const;
  if (Object.hasOwn(projections, tab.view))
    return text(projections[tab.view as keyof typeof projections]);
  if (tab.view === "week") return text("showWeek");
  if (tab.view === "new-meeting") return text("newMeeting");
  if (tab.view === "new-task") return text("newTask");
  const record = tab.view === "meeting" ? data.meetings : data.tasks;
  return mentionText(
    data,
    record.find((row) => row.id === tab.selected)?.title ?? text("tabUnavailable"),
  );
}

/**
 * Keep the close button beside the title so each action has its own keyboard target.
 * @param button - Native selector with a literal, possibly recovered, caption.
 * @param view - Saved destination of this tab.
 * @param number - One-based position used to distinguish repeated titles.
 * @returns Tab surface that can also hold the active view's close button.
 */
export function tabItem(button: HTMLButtonElement, view: TabView["view"], number: number): HTMLElement {
  const item = document.createElement("div");
  item.className = "tab-item";
  const title = document.createElement("span");
  title.textContent = button.textContent;
  button.title = text("tabName", { title: button.title, number });
  button.setAttribute("aria-label", button.title);
  const kind = view === "action" || view === "new-task" ? "task" : "document";
  button.replaceChildren(tabIcon(view === "week" ? "calendar" : kind), title);
  button.className = "tab-title";
  item.append(button);
  return item;
}

/**
 * Allow horizontal keyboard browsing without switching away from unsaved input.
 * @returns Scrollable row with ordinary Enter and Space activation on every button.
 */
export function tabStrip(): HTMLElement {
  const strip = document.createElement("div");
  strip.className = "tab-strip";
  strip.onkeydown = (event) => {
    const buttons = Array.from(strip.querySelectorAll<HTMLButtonElement>(".tab-title"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next = new Map([
      ["ArrowLeft", index - 1],
      ["ArrowRight", index + 1],
      ["Home", 0],
      ["End", buttons.length - 1],
    ]).get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    buttons[(next + buttons.length) % buttons.length].focus();
  };
  return strip;
}
