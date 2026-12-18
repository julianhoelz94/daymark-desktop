/** @file Bind the window sidebar without losing the current document or search index. */
import type { Editor } from "./editor";
import { element } from "./elements";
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
    if (topic.color && /^#[a-f0-9]{6}$/i.test(topic.color))
      button.style.setProperty("--color", topic.color);
    button.onclick = () => editor.filterTopic(topic.id);
    list.append(button);
  }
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
    sidebar.closest("main")!.onkeydown = (event) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k" ||
        event.altKey ||
        event.shiftKey
      )
        return;
      event.preventDefault();
      collapse(false);
      box.focus();
      box.select();
    };
  }
}
