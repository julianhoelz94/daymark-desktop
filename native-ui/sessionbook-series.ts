/** @file Preview empty future meetings and change a single date independently of its series. */
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { command } from "./features";
import { calendarDay, text } from "./labels";
import { button, caption, commit, field, panel, toggle, type Meeting } from "./sessionbook-common";
import { next } from "./taskflow-calendar";

/**
 * Move the displayed day without touching the original series anchor or any task plan.
 * @param editor - Active workspace.
 * @param item - The one meeting being changed.
 */
function reschedule(editor: Editor, item: Meeting): void {
  const box = panel("sbChange");
  const input = field(box, "meeting-new-date", "meetingDate", "input");
  input.value = item.day ? calendarDay(item.day) : "";
  input.placeholder = text("dateHint");
  const save = button("reschedule-confirm", text("sbDate"), () => {
    commit(editor, box, { kind: "reschedule", meetingId: item.id, day: isoDay(input.value) });
  });
  box.append(save);
  save.disabled = true;
  input.oninput = () => {
    try {
      save.disabled = isoDay(input.value) === item.day;
    } catch {
      save.disabled = true;
    }
    input.setAttribute(
      "aria-invalid",
      String(save.disabled && input.value !== calendarDay(item.day ?? "")),
    );
  };
  input.focus();
  input.select();
}

/**
 * Use the shared anchor calculator without inheriting task completion or missed-date rules.
 * @param start - The first meeting's original date.
 * @param cadence - Daily, weekly, monthly or yearly.
 * @param count - Number of dates to preview.
 * @returns A finite set of legal dates strictly after the selected meeting.
 */
function preview(start: string, cadence: string, count: number): string[] {
  const days: string[] = [];
  if (!Number.isInteger(count) || count < 1 || count > 52) return days;
  for (let i = 0; i < count; i++) {
    const date = next(start, days.at(-1) ?? start, cadence, 1, []);
    if (!date) break;
    days.push(date);
  }
  return days;
}

/**
 * Default to two upcoming weekly meetings, with explicit skips.
 * @param editor - Meeting editor.
 * @param item - Existing dated meeting.
 */
function schedule(editor: Editor, item: Meeting): void {
  const box = panel("sbRepeat");
  const cadence = field(box, "series-cadence", "sbCadence", "select");
  for (const key of ["sbDaily", "sbWeekly", "sbMonthly", "sbYearly"] as const) {
    cadence.add(new Option(text(key), key.slice(2).toLowerCase()));
  }
  cadence.value = "weekly";
  const count = field(box, "series-count", "sbUpcoming", "input");
  count.type = "number";
  count.min = "1";
  count.max = "52";
  count.value = "2";
  const list = document.createElement("div");
  list.id = "series-dates";
  list.className = "session-list";
  /** Read checked dates in calendar order. @returns Reviewed ISO dates. */
  const selected = () =>
    Array.from(list.querySelectorAll<HTMLInputElement>(":checked"), (row) => row.value);
  const create = button("series-confirm", text("sbSchedule"), () => {
    commit(editor, box, {
      kind: "repeat",
      meetingId: item.id,
      cadence: cadence.value,
      dates: selected(),
    });
  });
  /** Allow one or more upcoming dates only. */
  const update = () => {
    create.disabled = !selected().length;
  };
  /** Calculate the preview only after the user requests it or changes cadence or count. */
  const show = () => {
    list.replaceChildren();
    for (const day of preview(item.day!, cadence.value, count.valueAsNumber)) {
      toggle(list, calendarDay(day), true).value = day;
    }
    update();
  };
  list.oninput = update;
  cadence.oninput = count.oninput = show;
  box.append(text("sbSkipped"), list, create);
  show();
  cadence.focus();
}

/**
 * Surface the live date, its original slot and the exact record to open.
 * @param editor - Current workspace.
 * @param seriesId - Stable group identity.
 */
function members(editor: Editor, seriesId: string): void {
  const data = editor.drafts.data;
  const box = panel("sbGroup");
  const entries = data.workflows!.sessionbook!.series.filter((s) => s.seriesId === seriesId);
  for (const slot of entries) {
    const item = data.meetings.find((m) => m.id === slot.meetingId);
    if (!item) continue;
    const original = text("sbAnchor", { day: calendarDay(slot.originalDay) });
    const name = caption(data, item) + (item.day !== slot.originalDay ? " · " + original : "");
    const link = command(name, () => editor.openRecord("meeting", item.id));
    link.disabled = item.id === editor.selected;
    box.append(link);
  }
}

/**
 * Keep quick capture separate from scheduling. Read-only meetings retain series navigation.
 * @param editor - Current meeting editor.
 * @param tools - Meeting command row.
 */
export function dates(editor: Editor, tools: HTMLElement): void {
  const data = editor.drafts.data;
  const item = data.meetings.find((m) => m.id === editor.selected)!;
  const slot = data.workflows!.sessionbook!.series.find((s) => s.meetingId === item.id);
  if (data.writable)
    tools.append(button("reschedule-meeting", text("sbDate"), () => reschedule(editor, item)));
  if (slot)
    tools.append(button("meeting-series", text("sbGroup"), () => members(editor, slot.seriesId)));
  else if (data.writable && item.day && !data.topics.find((t) => t.id === item.topicId)?.archived)
    tools.append(button("repeat-meeting", text("sbRepeat"), () => schedule(editor, item)));
}
