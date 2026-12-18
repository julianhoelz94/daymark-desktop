/** @file Local reminder eligibility and atomic delivery across windows. */
import type { Editor } from "./editor";
import { busy, run, status } from "./elements";
import { calendarDay, text } from "./labels";
import { offset } from "./week-days";

/** One opt-in window on a designated installation. */
export type Mode = "off" | "morning" | "evening";
/** Device-local state plus shared totals. Missing dates have never been reported. */
export interface Hours {
  mode: Mode;
  elsewhere: boolean;
  notices: string[];
  hours: Record<string, number>;
  active: string | null;
  recent: string[];
}
declare module "./bridge" {
  /** Daily hours and delivery state on a compatible file. */
  interface Workflows {
    timebook?: Hours;
  }
}

/** Use the local calendar even after a clock change, then step in whole Gregorian days.
 * @param book - Current committed state.
 * @param now - Local wall clock, independent of stored dates.
 * @returns One eligible reporting day or an empty string outside the window.
 */
export function due(book: Hours, now: Date): string {
  const h = now.getHours();
  const evening = book.mode === "evening" && h >= 18;
  const morning = book.mode === "morning" && h >= 8 && h < 12;
  if (!evening && !morning) return "";
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
  const day = morning ? offset(today, -1) : today;
  return Object.hasOwn(book.hours, day) || book.notices.includes(day) ? "" : day;
}

/** Request permission only during an explicit opt-in gesture. A denial leaves in-app delivery.
 * @returns Whether system notifications are available.
 */
export async function permission(): Promise<boolean> {
  try {
    return (
      "Notification" in window &&
      (Notification.permission === "granted" ||
        (Notification.permission === "default" &&
          (await Notification.requestPermission()) === "granted"))
    );
  } catch {
    return false;
  }
}

/** Always retain an in-app message even when the WebView blocks desktop notifications.
 * @param day - Already claimed report date.
 */
function notify(day: string): void {
  const message = text("hoursNotice", { day: calendarDay(day) });
  status(message);
  try {
    if ("Notification" in window && Notification.permission === "granted")
      new Notification(text("hoursTitle"), { body: message, tag: "daymark-" + day });
  } catch {
    status(message + " " + text("hoursDenied"));
  }
}

let timer: number | undefined;
/** Check in the active window without interrupting an editor or racing another host operation.
 * @param editor - Current file binding.
 * @param root - Timer owner for this render.
 * @param book - Last committed reminder preferences.
 */
export function watch(editor: Editor, root: HTMLElement, book: Hours): void {
  window.clearTimeout(timer);
  if (book.mode === "off") return;
  /** A new render or a closed file retires the previous callback. */
  const tick = () => {
    if (!root.isConnected) return;
    timer = window.setTimeout(tick, 60000);
    const day = due(book, new Date());
    if (
      !day ||
      busy() ||
      document.querySelector("dialog[open],:is(input,textarea,[contenteditable]):focus")
    )
      return;
    void run(async () => {
      try {
        await editor.drafts.commit({
          kind: "workflow",
          feature: "timebook",
          edit: { kind: "claim", day, mode: book.mode },
        });
        editor.paint();
        notify(day);
        return;
      } catch (error) {
        if (!(error instanceof Error && error.message === "stale_revision")) throw error;
        await editor.drafts.refresh();
      }
      editor.paint();
    });
  };
  timer = window.setTimeout(tick, 500);
}
