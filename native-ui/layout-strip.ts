/** @file Native keyboard controls, measured tab outlines and calendar captions. */
import type { Editor } from "./editor";
import { run } from "./elements";
import { text, type Label } from "./labels";
import type { Layout } from "./layout";
import { caption, tabIcon, tabItem, tabStrip, type TabView } from "./tab-view";

/**
 * Create one accessible command. Titles are always literal text.
 * @param id - Stable control identifier.
 * @param name - Localized caption.
 * @param action - Serialized operation to perform.
 * @returns Control ready for the tab strip or confirmation prompt.
 */
export function button(id: string, name: string, action: () => Promise<void>): HTMLButtonElement {
  const node = document.createElement("button");
  node.id = id;
  node.type = "button";
  node.textContent = name;
  node.title = name;
  node.onclick = () => run(action);
  return node;
}

/**
 * Give each compact command a localized name even when only its icon is visible.
 * @param id - Stable control and shape identifier.
 * @param key - Action key for the accessible label and tooltip.
 * @param action - Serialized operation performed on activation.
 * @returns Native keyboard button with a decorative glyph.
 */
export function command(
  id: "tab-close" | "tab-new" | "tab-detach" | "tab-return",
  key: Label,
  action: () => Promise<void>,
): HTMLButtonElement {
  const node = button(id, text(key), action);
  node.setAttribute("aria-label", node.title);
  node.className = "tab-command";
  node.replaceChildren(tabIcon(id));
  return node;
}

/**
 * Keep the selected week's dates short and independent of the system time zone.
 * @param tab - Calendar tab or ordinary document.
 * @returns Visible range, or no override for an unbound week or other views.
 */
function weekRange(tab: TabView): string {
  if (tab.view !== "week") return "";
  const first = new Date(tab.calendar.anchor + "T12:00:00Z");
  if (!Number.isFinite(first.getTime())) return "";
  first.setUTCDate(first.getUTCDate() + 1 - (first.getUTCDay() || 7));
  const last = new Date(first);
  last.setUTCDate(first.getUTCDate() + (tab.calendar.workdays ? 4 : 6));
  if (last.getUTCFullYear() > 9999) last.setUTCFullYear(9999, 11, 31);
  const language = document.documentElement.lang;
  const locale = language && language !== "en" ? language : "en-GB";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).formatRange(first, last);
}

/**
 * Draw just the outline. The sloped edges retain their proportions as the title width changes.
 * @param item - One measured tab containing a native title button and optional close button.
 */
export function outline(item: Element): void {
  if (!item.clientWidth || !item.clientHeight) return;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const scale = Math.max(1, item.clientHeight / 32);
  const w = item.clientWidth / scale;
  const h = item.clientHeight / scale;
  const inset = Math.min(4, Math.round(w * 0.19));
  const start = inset + 3;
  const top = `${inset} 4 Q${inset + 0.5} 1.5 ${start} 1.5 H${w - start} Q${w - inset - 0.5} 1.5 ${w - inset} 4`;
  const face = document.createElementNS(ns, "path");
  const ridge = document.createElementNS(ns, "path");
  face.setAttribute("d", `M0 ${h} L${top} L${w} ${h}`);
  ridge.classList.add("ridge");
  ridge.setAttribute("d", "M" + top);
  svg.classList.add("tab-shape");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.append(face, ridge);
  item.querySelector(".tab-shape")?.remove();
  item.prepend(svg);
}

/**
 * Support vertical mouse wheels without interfering with trackpads or zoom gestures.
 * @param event - Wheel movement on a scrollable strip.
 */
function scrollTabs(event: WheelEvent): void {
  const strip = event.currentTarget as HTMLElement;
  if (event.ctrlKey || event.deltaX || strip.scrollWidth <= strip.clientWidth) return;
  event.preventDefault();
  strip.scrollLeft += event.deltaY * (event.deltaMode ? 30 : 1);
}

/**
 * Render only the scrollable document titles.
 * @param editor - Current file.
 * @param all - Ordered visible tabs.
 * @param view - Active tab.
 * @param restored - Unopened draft checkpoints.
 * @param layout - Pin and companion state.
 * @param select - Switch to a suspended tab.
 * @param close - Close the active tab after any confirmation.
 * @param shapes - Optional resize observer.
 * @returns Strip with independent keyboard controls.
 */
export function drawStrip(
  editor: Editor,
  all: TabView[],
  view: TabView,
  restored: Set<string>,
  layout: Layout,
  select: (tab: TabView) => Promise<void>,
  close: () => Promise<void>,
  shapes?: ResizeObserver,
): HTMLElement {
  const strip = tabStrip();
  strip.onwheel = scrollTabs;
  for (const [index, tab] of all.entries()) {
    const title = caption(editor, tab);
    const range = weekRange(tab);
    const prefix = restored.has(tab.id) ? text("tabRecovered") + " · " : "";
    const name = prefix + (range || title);
    const node = button("tab-" + tab.id, name, () => select(tab));
    if (range) node.title = prefix + text("tabWeek", { title, range });
    const item = tabItem(node, tab.view, index + 1);
    layout.mark(tab, node);
    strip.append(item);
    shapes?.observe(item);
    if (tab === view) {
      node.setAttribute("aria-current", "page");
      item.classList.add("tab-active");
      if (all.length > 1 && !layout.pinned.has(tab.id))
        item.append(command("tab-close", "tabClose", () => close()));
    }
  }
  return strip;
}
