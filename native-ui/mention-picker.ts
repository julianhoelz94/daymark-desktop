/** @file A keyboard listbox for selecting references without moving the editor's caret. */
import type { Workspace } from "./bridge";
import type { Editor } from "./editor";
import { text } from "./labels";
import { catalog, context, inline, type Place } from "./mention-data";

/** A single active plain text control. */
type Field = HTMLInputElement | HTMLTextAreaElement;
/** A replacement range in DOM UTF-16 offsets. */
interface Query {
  start: number;
  end: number;
  value: string;
}

/**
 * Require a fresh word boundary. Email addresses, adjacent at signs and saved tokens
 * never start the chooser. A selection is outside the completion range.
 * @param field - Active single or multiline control.
 * @returns Position and text for the current candidate.
 */
function query(field: Field): Query | undefined {
  const end = field.selectionStart;
  if (end === null || end !== field.selectionEnd) return;
  const before = field.value.slice(0, end);
  const match = /(?:^|[\s({])@([^@\[\]\r\n]{0,80})$/u.exec(before);
  if (match) return { start: end - match[1].length - 1, end, value: match[1] };
}

/**
 * Prefer exact titles and then prefixes. Include type and topic in the search.
 * @param data - Snapshot from the editor that raised the event.
 * @param value - Characters after the at sign.
 * @returns Matching live records, excluding internal backlink-only fields.
 */
function choices(data: Workspace, value: string): Place[] {
  const key = value.trim().toLowerCase();
  const words = key.split(/\s+/u);
  const ranked: Place[][] = [[], [], []];
  for (const item of catalog(data).places.values()) {
    if (item.kind === "inbox" || item.kind === "decision") continue;
    const title = item.title.toLowerCase();
    const search = title + " " + context(item).toLowerCase();
    if (words.every((word) => search.includes(word))) {
      ranked[title === key ? 0 : title.startsWith(key) ? 1 : 2].push(item);
    }
  }
  return ranked.flat();
}

/**
 * Attach the menu to the active dialog or workspace, so redrawing either removes it.
 * @param field - Origin field.
 * @returns Visible picker container positioned above or below the field.
 */
function popup(field: Field): HTMLElement {
  const area = document.createElement("div");
  area.className = "mention-picker";
  const rect = field.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom;
  const up = below < 220 && rect.top > below;
  area.style[up ? "bottom" : "top"] = (up ? window.innerHeight - rect.top : rect.bottom) + 4 + "px";
  area.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 378)) + "px";
  area.style.maxHeight = Math.max(110, (up ? rect.top : below) - 14) + "px";
  const hint = document.createElement("small");
  hint.textContent = text("mentionHint");
  area.append(hint);
  (field.closest("dialog, main") ?? field.parentElement!).append(area);
  return area;
}

/** One transient search bound to one exact field range and snapshot. */
class Picker {
  private area: HTMLElement;
  private list = document.createElement("div");
  private current = 0;
  private page = -1;
  /**
   * Show the first page at the active text field.
   * @param field - Control that owns the active descendant.
   * @param results - All matching local records.
   * @param select - Confirm a single record.
   */
  constructor(
    private field: Field,
    private results: Place[],
    private select: (target: Place) => void,
  ) {
    this.area = popup(field);
    this.list.id = "mention-options";
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", text("mentionChoose"));
    this.area.prepend(this.list);
    field.setAttribute("aria-controls", this.list.id);
    this.draw();
  }

  /** Render a bounded page, leaving the full set reachable by keyboard. */
  private draw(): void {
    const page = Math.floor(this.current / 6) * 6;
    if (page !== this.page) {
      this.page = page;
      this.list.replaceChildren();
      for (const [offset, item] of this.results.slice(page, page + 6).entries()) {
        const index = page + offset;
        const row = document.createElement("button");
        row.type = "button";
        row.id = "mention-option-" + index;
        row.tabIndex = -1;
        row.setAttribute("role", "option");
        row.setAttribute("aria-posinset", String(index + 1));
        row.setAttribute("aria-setsize", String(this.results.length));
        row.textContent = item.title;
        const details = document.createElement("small");
        details.textContent = context(item);
        row.append(details);
        row.onmousedown = (event) => event.preventDefault();
        row.onclick = () => this.select(item);
        this.list.append(row);
      }
    }
    const selected = this.list.children[this.current - page] as HTMLElement;
    for (const node of this.list.children) node.setAttribute("aria-selected", String(node === selected));
    this.field.setAttribute("aria-activedescendant", selected.id);
    selected.scrollIntoView?.({ block: "nearest" });
  }

  /** Remove a stale picker without changing selection or text. */
  close(): void {
    this.area.remove();
    this.field.removeAttribute("aria-controls");
    this.field.removeAttribute("aria-activedescendant");
  }

  /** Handle only completion keys. @param key - Bare key. @returns Whether it belongs to this picker. */
  handle(key: string): boolean {
    if (key === "Enter") this.select(this.results[this.current]);
    else if (key === "ArrowDown" || key === "ArrowUp") {
      this.current =
        (this.current + (key === "ArrowDown" ? 1 : -1) + this.results.length) % this.results.length;
      this.draw();
    } else return false;
    return true;
  }
}

/**
 * Keep the original cursor on dismissal. Only an explicit choice replaces typed text.
 * @param editor - Current file and snapshot.
 * @param field - Plain text or multiline field in this editor.
 */
export function bindMentions(editor: Editor, field: Field): void {
  if (!editor.drafts.data.writable || field.dataset.mentions) return;
  field.dataset.mentions = "true";
  field.setAttribute("aria-autocomplete", "list");
  let picker: Picker | undefined;
  let dismissed: number | undefined;
  /** Release the list before resuming the agenda's normal debounce. */
  function close() {
    if (!picker) return;
    picker.close();
    picker = undefined;
    field.dispatchEvent(new Event("mentions-closed"));
  }
  /** Track IME-safe text at this cursor only. */
  function refresh() {
    close();
    const current = query(field);
    if (!current || current.start !== dismissed) dismissed = undefined;
    if (!current || dismissed !== undefined) return;
    const data = editor.drafts.data;
    const matches = choices(data, current.value);
    if (!matches.length) return;
    picker = new Picker(field, matches, (item) => {
      close();
      const live = query(field);
      if (
        !field.isConnected ||
        data !== editor.drafts.data ||
        live?.start !== current.start ||
        live.value !== current.value
      )
        return;
      field.setRangeText(inline(data, item) + " ", current.start, current.end, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus();
    });
  }
  field.addEventListener("input", (event) => {
    if (!(event as InputEvent).isComposing) refresh();
  });
  field.addEventListener("compositionstart", close);
  field.addEventListener("compositionend", refresh);
  field.addEventListener("blur", close);
  field.addEventListener("pointerdown", close);
  field.addEventListener(
    "keydown",
    (event) => {
      const key = event as KeyboardEvent;
      if (!picker || key.isComposing || key.ctrlKey || key.metaKey || key.altKey || key.shiftKey) return;
      if (key.key === "Escape") {
        dismissed = query(field)?.start;
        close();
      } else if (!picker.handle(key.key)) {
        if (["Tab", "Home", "End", "ArrowLeft", "ArrowRight"].includes(key.key)) close();
        return;
      }
      key.preventDefault();
      key.stopImmediatePropagation();
    },
    true,
  );
}
