/** @file Explicit carryover, keeping the selection visible when a concurrent reply changes it. */
import type { Workspace } from "./bridge";
import { isoDay } from "./date-field";
import type { Editor } from "./editor";
import { command } from "./features";
import { text } from "./labels";
import { button, caption, commit, field, panel, toggle } from "./sessionbook-common";

/** A question in the preview and its separate consent when answered. */
interface Choice {
  pointId: string;
  selected: HTMLInputElement;
  consent?: HTMLInputElement;
}

/**
 * Include nonblank replies only. A note or decision never answers a point.
 * @param data - Live data for this review.
 * @param id - Stable point ID.
 * @returns Answer text to show above the opt-in.
 */
function replies(data: Workspace, id: string): string[] {
  return data.replies.filter((r) => r.pointId === id && r.text.trim()).map((r) => r.text);
}

/**
 * Keep the original questions in discussion order, never auto-selecting new questions on refresh.
 * @param list - Visible question list.
 * @param data - Snapshot being reviewed.
 * @param selected - Current user selection by identity.
 * @param available - Original preview identities.
 * @returns Checkbox controls for the same stable points.
 */
function questions(
  list: HTMLElement,
  data: Workspace,
  selected: Set<string>,
  available: Set<string>,
): Choice[] {
  list.replaceChildren();
  return data.points
    .filter((p) => available.has(p.id))
    .map((p) => {
      const row = document.createElement("section");
      const choice: Choice = { pointId: p.id, selected: toggle(row, p.text, selected.has(p.id)) };
      const answers = replies(data, p.id);
      if (answers.length) {
        const detail = document.createElement("blockquote");
        detail.textContent = answers.join("\n");
        row.append(detail);
        choice.consent = toggle(row, text("sbAnswered"), false);
        choice.consent.className = "session-consent";
      }
      list.append(row);
      return choice;
    });
}

/**
 * Rebuild the picker with live open meetings and preserve a still-valid explicit choice.
 * @param data - Last reviewed records.
 * @param meetingId - Source to exclude.
 * @param picker - Destination meeting.
 * @param topics - Topic for an explicitly created meeting.
 * @returns Whether the selected destination became unavailable.
 */
function destinations(
  data: Workspace,
  meetingId: string,
  picker: HTMLSelectElement,
  topics: HTMLSelectElement,
): boolean {
  const prior = picker.value;
  const topic = topics.value || data.meetings.find((m) => m.id === meetingId)?.topicId;
  picker.replaceChildren(new Option(text("sbSelect"), ""));
  topics.replaceChildren();
  for (const candidate of data.meetings) {
    if (candidate.id === meetingId || data.workflows!.timeline?.completed[candidate.id] !== undefined)
      continue;
    picker.add(new Option(caption(data, candidate), candidate.id));
  }
  for (const item of data.topics) {
    if (!item.archived) topics.add(new Option(item.title, item.id));
  }
  if (topics.length) picker.add(new Option(text("sbNew"), "new"));
  if (topic) topics.value = topic;
  picker.value = prior;
  return !!prior && !picker.value;
}

/**
 * Detect a repeat through any earlier meeting in this question's history.
 * @param data - Reviewed snapshot.
 * @param target - Chosen destination.
 * @param id - Selected source question.
 * @returns Whether the original or a carryover is already there.
 */
function repeated(data: Workspace, target: string, id: string): boolean {
  const origins = data.workflows!.sessionbook!.origins;
  const root = origins.find((o) => o.pointId === id)?.rootId ?? id;
  return (
    origins.some((o) => o.rootId === root && o.destinationId === target) ||
    data.points.some((p) => p.id === root && p.meetingId === target)
  );
}

/**
 * Reject invalid dates and duplicate transfers before sending a command.
 * @param data - Current records.
 * @param rows - Checked questions.
 * @param target - Destination meeting or explicit creation.
 * @param day - German date for a new meeting.
 * @returns Localized validation message, if needed.
 */
function warning(data: Workspace, rows: Choice[], target: string, day: string): string {
  if (rows.length > 256) return text("sbLimit");
  if (rows.some((row) => repeated(data, target, row.pointId))) return text("sbAlready");
  if (target === "new" && day) {
    try {
      isoDay(day);
    } catch {
      return text("invalid_date");
    }
  }
  return "";
}

/**
 * Collect private creation fields without creating anything until final confirmation.
 * @param box - Current preview.
 * @returns New meeting controls and their group.
 */
function creation(box: HTMLDialogElement) {
  const area = document.createElement("section");
  box.append(area);
  const topics = field(area, "postpone-topic", "sbNewTopic", "select");
  const title = field(area, "postpone-title", "sbNewTitle", "input");
  const day = field(area, "postpone-day", "sbNewDate", "input");
  day.placeholder = text("dateHint");
  return { area, topics, title, day };
}

/**
 * Show a single-question or unanswered preview. Renew consent after any stale revision.
 * @param editor - Source meeting.
 * @param pointId - Only this question, including an answered one, when specified.
 */
export function postpone(editor: Editor, pointId?: string): void {
  const meetingId = editor.selected;
  const data = editor.drafts.data;
  const box = panel(pointId ? "sbPostpone" : "sbBulk");
  const available = new Set(
    data.points
      .filter(
        (p) => p.meetingId === meetingId && (pointId ? p.id === pointId : !replies(data, p.id).length),
      )
      .map((p) => p.id),
  );
  if (!available.size) {
    box.append(text("sbEmptySet"));
    return;
  }
  const count = document.createElement("strong");
  count.id = "postpone-count";
  count.setAttribute("aria-live", "polite");
  const list = document.createElement("div");
  list.className = "session-list";
  box.append(count, list);
  const target = field(box, "postpone-target", "sbSelect", "select");
  const { area, topics, title, day } = creation(box);
  const message = document.createElement("p");
  const confirm = button("postpone-confirm", text("sbConfirm"), () => submit());
  box.append(
    message,
    confirm,
    command(text("sbCancel"), () => box.close()),
  );
  let rows: Choice[] = [];
  /** Read the current subset. @returns Checked questions in the displayed order. */
  const selected = () => rows.filter((row) => row.selected.checked);
  /** Synchronize the exact count and prerequisites for confirmation. */
  const refresh = () => {
    area.hidden = target.value !== "new";
    const choices = selected();
    count.textContent = text("sbCount", { count: choices.length });
    message.textContent = warning(editor.drafts.data, choices, target.value, day.value);
    const invalid = !area.hidden && !(topics.value && title.value.trim() && day.value);
    const pending = choices.some((row) => row.consent && !row.consent.checked);
    confirm.disabled =
      !!message.textContent ||
      pending ||
      invalid ||
      !target.value ||
      !choices.length ||
      rows.length !== available.size;
  };
  /** Recheck this selection. @param latest - Committed records for a new review. */
  const review = (latest: Workspace) => {
    const prior = new Set(selected().map((row) => row.pointId));
    rows = questions(list, latest, latest === data ? available : prior, available);
    const lost = destinations(latest, meetingId, target, topics);
    refresh();
    if (latest !== data) {
      box.querySelector<HTMLElement>(".session-error")!.textContent = reviewMessage(
        lost,
        rows,
        available,
      );
      const page = box.parentElement!;
      box.addEventListener(
        "close",
        () => {
          if (page.isConnected) editor.paint();
        },
        { once: true },
      );
    }
  };
  /** Create and transfer as one operation after all choices have been reviewed. */
  const submit = () => {
    const destination =
      target.value === "new"
        ? { create: { topicId: topics.value, title: title.value, day: isoDay(day.value) } }
        : { destinationId: target.value };
    const points = selected().map((row) => ({
      pointId: row.pointId,
      includeAnswered: !!row.consent?.checked,
    }));
    commit(
      editor,
      box,
      { kind: "postpone", meetingId, ...destination, points },
      (result) => {
        const id = target.value === "new" ? result.meetings.at(-1)!.id : target.value;
        editor.openRecord("meeting", id);
      },
      review,
    );
  };
  box.oninput = refresh;
  review(data);
  rows[0].selected.focus();
}

/**
 * Name the reason a selection must be reviewed again.
 * @param lost - Destination absent or completed.
 * @param rows - Refreshed questions.
 * @param available - Original point identities.
 * @returns Localized review request.
 */
function reviewMessage(lost: boolean, rows: Choice[], available: Set<string>): string {
  if (rows.length !== available.size) return text("sbMissing");
  if (lost) return text("sbLost");
  if (rows.some((row) => row.consent)) return text("answered_point");
  return text("sbReview");
}
