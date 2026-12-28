/** @file Keep keyboard search, rebuild progress and result navigation local to one editor. */
import { elapsed } from "./measure";
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { mentionText } from "./mention-data";
import { element } from "./elements";
import { calendarDay, text } from "./labels";
import { type Hit, SearchIndex } from "./search-index";

/** A redraw may reuse the same snapshot. A different snapshot always gets a new index. */
interface State {
  data: Workspace;
  query: string;
  archived: boolean;
  index?: SearchIndex | "building" | "failed";
  render: () => void;
  ready?: () => void;
}

const states = new WeakMap<Editor, State>();
const pageSize = 25;

/**
 * Build in short batches. An interrupted or superseded snapshot cannot replace a newer index.
 * @param editor - Lifetime boundary for the current search.
 * @param state - Snapshot and active panel, including the latest query.
 */
function build(editor: Editor, state: State): void {
  const next = new SearchIndex(state.data);
  state.index = "building";
  state.render();
  /** Run one batch and hand control back to the editor between batches. */
  function resume(): void {
    if (states.get(editor) !== state) return;
    try {
      if (!next.step()) {
        setTimeout(resume, 0);
        return;
      }
      state.index = next;
    } catch {
      state.index = "failed";
    }
    state.render();
    state.ready?.();
  }
  setTimeout(resume, 0);
}

/**
 * Distinguish duplicate titles without exposing internal keys to readers.
 * @param hit - One saved field and its parent records.
 * @returns Localized kind, topic, date and meeting title where applicable.
 */
export function context(hit: Hit): string {
  const parts = [text(hit.field)];
  if (hit.field !== "topic") parts.push(hit.topic.title);
  if (hit.meeting?.day) parts.push(calendarDay(hit.meeting.day));
  if (hit.due) parts.push(text("searchDue", { day: calendarDay(hit.due) }));
  if (hit.plan) parts.push(text("searchPlan", { day: calendarDay(hit.plan) }));
  if (hit.meeting && hit.field !== "searchMeeting") parts.push(hit.meeting.title);
  if (hit.topic.archived) parts.push(text("searchArchived"));
  return parts.join(" · ");
}

/**
 * Keep each result keyboard-accessible and render stored text literally.
 * @param editor - Controller for the current workspace.
 * @param hit - Matching field.
 * @returns Button that opens the exact matching record across topic filters.
 */
function result(editor: Editor, hit: Hit): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.id = hit.id;
  const detail = document.createElement("small");
  detail.textContent = context(hit);
  button.append(detail, mentionText(editor.drafts.data, hit.body));
  button.onclick = () => {
    if (!button.isConnected) return;
    if (hit.field === "topic") editor.chooseTopic(hit.id);
    else if (hit.meeting) editor.openRecord("meeting", hit.meeting.id, hit.focus);
    else editor.openRecord("action", hit.id, "action-name");
  };
  return button;
}

/**
 * Support Enter on the query and native buttons, arrows between matches, and Escape to clear.
 * @param box - Query input.
 * @param list - This panel's results.
 * @param event - Keyboard input within this panel.
 */
function navigate(box: HTMLInputElement, list: HTMLElement, event: KeyboardEvent): void {
  const target = event.target as HTMLElement;
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    box.value = "";
    box.dispatchEvent(new Event("input"));
    box.focus();
  } else if (target === box && event.key === "Enter") {
    list.querySelector("button")?.click();
  } else if (
    (event.key === "ArrowDown" || event.key === "ArrowUp") &&
    (target === box || list.contains(target))
  ) {
    event.preventDefault();
    const nodes = [box, ...list.querySelectorAll("button")];
    const current = nodes.findIndex((node) => node === target);
    nodes[current + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }
}

/**
 * Wire a fresh panel. All delayed work renders through the captured nodes of this editor,
 * even when a preview temporarily detaches its original screen.
 * @param editor - Window or preview with a validated snapshot.
 */
export function search(editor: Editor): void {
  const data = editor.drafts.data;
  const previous = states.get(editor);
  const same = previous?.data.repositoryId === data.repositoryId;
  const state: State =
    previous?.data === data
      ? previous
      : {
          data,
          query: same ? previous.query : "",
          archived: same && previous.archived,
          render,
        };
  state.render = render;
  states.set(editor, state);
  const panel = element("search-panel");
  const box = element<HTMLInputElement>("search-query");
  box.placeholder = text("searchLabel");
  const archive = element<HTMLInputElement>("search-archive");
  const message = element("search-message");
  const list = element("search-results");
  const retry = element("search-rebuild");
  const more = element("search-more");
  let matches: Hit[] = [];
  box.value = state.query;
  archive.checked = state.archived;

  /** Add a bounded number of buttons without replacing focused results. */
  function append(): void {
    const first = list.childElementCount;
    const buttons = matches.slice(first, first + pageSize).map((hit) => result(editor, hit));
    list.append(...buttons);
    const shown = list.childElementCount;
    more.hidden = shown === matches.length;
    message.textContent =
      matches.length === 1 ? text("searchOne") : text("searchMany", { shown, total: matches.length });
    if (first) (list.children[first] as HTMLElement).focus();
  }

  /** Read the latest input at completion time so an earlier keystroke cannot win. */
  function render(): void {
    list.replaceChildren();
    list.scrollTop = 0;
    more.hidden = true;
    retry.hidden = state.index !== "failed";
    if (!(state.index instanceof SearchIndex)) {
      panel.dataset.index = state.index;
      message.textContent = text(retry.hidden ? "searchBuilding" : "searchError");
      return;
    }
    panel.dataset.index = "ready";
    const start = performance.now();
    matches = state.index.find(state.query, state.archived);
    elapsed("search", start);
    if (matches.length) append();
    else message.textContent = state.query.trim() ? text("searchNone") : "";
  }

  box.oninput = archive.onchange = () => {
    state.query = box.value;
    state.archived = archive.checked;
    render();
  };
  panel.onkeydown = (event) => navigate(box, list, event);
  retry.onclick = () => build(editor, state);
  more.onclick = append;
  if (state.index) render();
  else build(editor, state);
}

/**
 * Share the sidebar's disposable index without changing its query or archive switch.
 * @param editor - Current snapshot owner.
 * @param query - Literal record search.
 * @param ready - Refresh only the latest palette once indexing completes.
 * @returns Matches, or a status while building or after an indexing failure.
 */
export function lookup(editor: Editor, query: string, ready: () => void): Hit[] | "building" | "failed" {
  const state = states.get(editor);
  if (!state || state.data !== editor.drafts.data) return "failed";
  if (state.index instanceof SearchIndex) return state.index.find(query, state.archived);
  if (state.index === "failed") return "failed";
  state.ready = ready;
  return "building";
}
