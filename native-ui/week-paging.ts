/** @file Keep narrow calendars aligned to whole days and describe the visible dates. */
import { calendarDay, text } from "./labels";
import { icon } from "./symbol";
import { button, node } from "./week-controls";

/** Format a column using the same abbreviated day and number as its heading.
 * @param column - Rendered calendar day.
 * @returns Short date without a time-zone conversion.
 */
function short(column: HTMLElement): string {
  return (
    column.querySelector(".week-dayname")!.textContent + " " + Number(column.dataset.day!.slice(-2))
  );
}

/** Page by the measured number of whole columns, including zoom and sidebar changes.
 * @param grid - Independent horizontal scroll region.
 * @param tools - Utility row with filters.
 */
export function paging(grid: HTMLElement, tools: HTMLElement): void {
  const days = Array.from(grid.querySelectorAll<HTMLElement>(".week-column"));
  const selected = days.findIndex((day) => day.classList.contains("week-selected"));
  const earlier = button(text("earlierDays"), () => page(-1), "week-earlier");
  const later = button(text("laterDays"), () => page(1), "week-later");
  icon(earlier, "M15 5l-7 7 7 7");
  icon(later, "M9 5l7 7-7 7");
  for (const control of [earlier, later]) control.setAttribute("aria-controls", grid.id);
  const range = node("span");
  range.id = "week-range";
  range.setAttribute("role", "status");
  const pager = node("div", "", "week-scroll");
  pager.append(earlier, range, later);
  tools.append(pager);
  grid.setAttribute("aria-describedby", range.id);
  let count = 0;

  /** Keep the chosen day in view only when the number of columns changes. */
  function refresh(): void {
    const width = days[0].getBoundingClientRect().width;
    if (!width || !grid.clientWidth) return;
    const size = Math.max(1, Math.min(days.length, Math.round(grid.clientWidth / width)));
    const max = days.length - size;
    if (size !== count) {
      const focus = selected < 0 ? days.length - 1 : selected;
      grid.scrollLeft = Math.max(0, Math.min(max, focus - Math.floor(size / 2))) * width;
      count = size;
    }
    const first = Math.max(0, Math.min(max, Math.round(grid.scrollLeft / width)));
    const last = first + size - 1;
    earlier.disabled = first === 0;
    later.disabled = first === max;
    pager.hidden = max === 0;
    const label = first === last ? short(days[first]) : short(days[first]) + " – " + short(days[last]);
    if (range.textContent !== label) range.textContent = label;
    range.title = calendarDay(days[first].dataset.day!) + " – " + calendarDay(days[last].dataset.day!);
  }

  /** Move by one viewport without changing the saved week.
   * @param direction - Earlier or later dates.
   */
  function page(direction: number): void {
    grid.scrollLeft += direction * grid.clientWidth;
    refresh();
  }
  refresh();
  grid.addEventListener("scroll", refresh);
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(() => {
    if (grid.isConnected) refresh();
    else observer.disconnect();
  });
  observer.observe(grid);
  observer.observe(days[0]);
}

/** Show Monday only during a local drag and leave card geometry unchanged.
 * @param grid - Source grid.
 * @param tools - Host for this week's drop target.
 * @param target - Local target for the following Monday.
 */
export function mondayHint(grid: HTMLElement, tools: HTMLElement, target: HTMLElement): void {
  tools.append(target);
  target.setAttribute("aria-hidden", "true");
  grid.addEventListener("dragstart", (event) => {
    if (event.defaultPrevented || !(event.target as Element).closest('.week-card[draggable="true"]'))
      return;
    target.classList.add("week-drag-active");
    target.removeAttribute("aria-hidden");
  });
  /** Clear both completed and abandoned gestures without affecting the registered drop handler. */
  function clear(): void {
    target.classList.remove("week-drag-active");
    target.setAttribute("aria-hidden", "true");
  }
  grid.addEventListener("dragend", clear, true);
  grid.addEventListener("drop", clear, true);
  target.addEventListener("drop", clear, true);
}
