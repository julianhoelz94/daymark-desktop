/** @file Validate calendar inputs before issuing any storage commands. */
import type { Capture } from "../entities/action";

/**
 * Validate a calendar date in UTC to avoid daylight-saving shifts at midnight.
 * @param value - ISO calendar day from a date control.
 * @returns The original day without a time component.
 * @throws RangeError for incomplete or impossible dates.
 */
export function calendarDay(value: string): string {
  const date = new Date(value + "T12:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RangeError("Choose a valid calendar day.");
  }
  return value;
}

/**
 * Reject blank text but keep internal line breaks in replies.
 * @param value - Untrusted text from a meeting window.
 * @returns Text without incidental outer whitespace.
 */
function required(value: string): string {
  const text = value.trim();
  if (!text) throw new Error("Complete the meeting and task details.");
  return text;
}

/**
 * Check every field before creating either half of the linked pair.
 * @param draft - User input from a capture form.
 * @returns Cleaned data with independently validated dates.
 */
export function validateCapture(draft: Capture): Capture {
  return {
    meeting: required(draft.meeting),
    reply: required(draft.reply),
    task: required(draft.task),
    planned: calendarDay(draft.planned),
    due: calendarDay(draft.due),
  };
}
