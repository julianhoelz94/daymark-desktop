/** @file Bind the window sidebar without losing the current document or search index. */
import { bindCommands } from "./commands";
import type { Editor } from "./editor";
import type { Workspace } from "./bridge";
import { element, run } from "./elements";
import { dialog } from "./features";
import { topicColors } from "./topic-colors";
import { count, text } from "./labels";
import { month } from "./month";
import { search } from "./search";
import { navigation, topics } from "./topics";

/**
 * Provide direct shortcuts for active topics. The native menu also includes archived
 * topics and the combined view. Count task records once even for recurring work.
 * @param editor - Current topic filter and committed workspace.
 */
function shortcuts(editor: Editor): void {
  const { data } = editor.drafts;
  const list = element("topic-list");
  const totals = new Map<string, number>();
  for (const { topicId } of data.tasks.filter(
    (t) => !data.workflows || !["completed", "not_relevant"].includes(t.status),
  ))
    totals.set(topicId, (totals.get(topicId) ?? 0) + 1);
  for (const topic of data.topics) {
    if (topic.archived && topic.id !== editor.topic) continue;
    const button = document.createElement("button");
    const number = totals.get(topic.id) ?? 0;
    const badge = document.createElement("span");
    badge.textContent = String(number);
    badge.setAttribute("aria-label", count("actions", number));
    button.textContent = topic.title;
    button.append(badge);
    button.dataset.id = topic.id;
    if (topic.id === editor.topic) button.setAttribute("aria-current", "true");
    button.onclick = () => editor.filterTopic(topic.id);
    const row = document.createElement("div");
    row.className = "topic-row";
    const dot = document.createElement("button");
    dot.className = "topic-dot";
    dot.type = "button";
    dot.id = "topic-dot-" + topic.id;
    dot.disabled = !data.writable;
    dot.title = text("changeTopicColor", { topic: topic.title });
    dot.setAttribute("aria-label", dot.title);
    dot.setAttribute("aria-haspopup", "dialog");
    dot.style.setProperty("--color", topic.color ?? "#007AFF");
    dot.onclick = () => colorDialog(editor, topic, dot);
    row.append(button, dot);
    list.append(row);
  }
}

/**
 * Edit the selected dot without switching filters or navigating away from a draft.
 * @param editor - Repository that owns this sidebar.
 * @param topic - Bound identity and original color.
 * @param dot - Control to focus again after a successful update.
 */
function colorDialog(editor: Editor, topic: Workspace["topics"][number], dot: HTMLButtonElement): void {
  const panel = dialog(dot.title);
  panel.classList.add("color-dialog");
  const swatches = document.createElement("div");
  const custom = document.createElement("input");
  const original = topic.color ?? "#007AFF";
  custom.type = "color";
  custom.value = original;
  custom.setAttribute("aria-label", text("topicCustomColor"));
  const label = document.createElement("label");
  const code = document.createElement("code");
  code.textContent = original.toUpperCase();
  label.append(custom, text("topicCustomColor"), code);
  /** Apply one saved choice. @param value - Six-digit native or preset color. */
  async function change(value: string): Promise<void> {
    await editor.drafts.commit({
      kind: "manageTopic",
      edit: { topicId: topic.id, field: "color", value },
    });
    panel.close();
    editor.paint();
    document.getElementById(dot.id)?.focus();
  }
  custom.onchange = () =>
    run(async () => {
      try {
        await change(custom.value);
      } finally {
        custom.value = original;
      }
    });
  topicColors(swatches, original, change);
  panel.append(swatches, label);
  (swatches.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? custom).focus();
}

/** Keep the sidebar preference within one repository window, including tab changes. */
export class Sidebar {
  private collapsed = false;

  /** Mount a fresh navigation panel. @param editor - Active workspace. */
  render(editor: Editor): void {
    const empty = !editor.drafts.data.topics.length;
    const week = element("week-open");
    week.onclick = () => editor.show("week");
    if (editor.view === "week") week.setAttribute("aria-current", "page");
    element("meeting-list").hidden = empty;
    element("month").hidden = empty;
    topics(editor);
    search(editor);
    if (!empty) {
      shortcuts(editor);
      navigation(editor);
      month(editor);
    }
    const sidebar = element("sidebar");
    const toggle = element("toggle-sidebar");
    const box = element<HTMLInputElement>("search-query");
    const mac = navigator.platform.startsWith("Mac");
    box.placeholder = text("quickFind");
    element("search-shortcut").textContent = text(mac ? "macFindShortcut" : "findShortcut");
    /** Expand navigation in place, preserving focus and scroll position. @param hide - Focus mode. */
    const collapse = (hide: boolean) => {
      if (!overlay) this.collapsed = hide;
      sidebar.hidden = hide;
      toggle.setAttribute("aria-expanded", String(!hide));
    };
    let overlay = getComputedStyle(sidebar).position === "fixed";
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => {
        if (!sidebar.isConnected) {
          observer.disconnect();
          return;
        }
        const next = getComputedStyle(sidebar).position === "fixed";
        if (next === overlay) return;
        overlay = next;
        collapse(!empty && (overlay || this.collapsed));
      });
      observer.observe(sidebar.closest("main")!);
    }
    collapse(!empty && (this.collapsed || overlay));
    toggle.onclick = () => collapse(!sidebar.hidden);
    bindCommands(editor, sidebar.closest("main")!, () => {
      collapse(false);
      box.focus();
      box.select();
    });
  }
}
