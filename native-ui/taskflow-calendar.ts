/** @file Date-only preview, matching the native Gregorian recurrence calculator. */
import type { Rule, Series } from "./taskflow-state";

/** Calendar arithmetic uses whole UTC days only. */
const day = 86400000;

/**
 * Read a date independent of the local offset.
 * @param iso - Validated local day.
 * @returns UTC day counter.
 */
function index(iso: string): number {
  return Date.parse(iso + "T00:00:00Z") / day;
}

/**
 * Bound generated days to the repository calendar.
 * @param n - Whole UTC day.
 * @returns Calendar date if in range.
 */
function format(n: number): string | undefined {
  const date = new Date(n * day);
  if (!(date.getUTCFullYear() > 0 && date.getUTCFullYear() < 10000)) return;
  return date.toISOString().slice(0, 10);
}

/**
 * Monday-based weekday independent of locale.
 * @param n - Whole UTC day.
 * @returns One through seven.
 */
function weekday(n: number): number {
  return new Date(n * day).getUTCDay() || 7;
}

/**
 * Search the first two eligible weeks, regardless of offline gap.
 * @param origin - Calendar anchor.
 * @param first - Earliest allowed day.
 * @param interval - Number of weeks.
 * @param days - Selected weekdays, defaulting to anchor.
 * @returns Next matching calendar date.
 */
function weekly(origin: number, first: number, interval: number, days: number[]): string | undefined {
  const monday = origin - weekday(origin) + 1;
  const stride = 7 * interval;
  const current = monday + Math.floor((first - monday) / stride) * stride;
  const chosen = days.length ? days : [weekday(origin)];
  for (const week of [current, current + stride]) {
    for (let i = 0; i < 7; i++) if (week + i >= first && chosen.includes(i + 1)) return format(week + i);
  }
  return;
}

/**
 * Clamp from the original day, including leap-day anniversaries.
 * @param origin - Calendar anchor.
 * @param first - Earliest allowed day.
 * @param stride - Interval in calendar months.
 * @returns Next matching calendar date.
 */
function monthly(origin: number, first: number, stride: number): string | undefined {
  const anchor = new Date(origin * day);
  const cursor = new Date(first * day);
  const months =
    (cursor.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    cursor.getUTCMonth() -
    anchor.getUTCMonth();
  const current = Math.floor(months / stride) * stride;
  for (const delta of [current, current + stride]) {
    const end = new Date(origin * day);
    end.setUTCMonth(anchor.getUTCMonth() + delta + 1, 0);
    end.setUTCDate(Math.min(anchor.getUTCDate(), end.getUTCDate()));
    if (end.getTime() / day >= first) return format(end.getTime() / day);
  }
  return;
}

/**
 * Compute the earliest scheduled date strictly after the cursor.
 * @param start - Original ISO day.
 * @param after - Exclusive ISO cursor.
 * @param frequency - Daily, weekly, monthly or yearly.
 * @param interval - Positive count of units.
 * @param weekdays - Selected ISO weekdays for weekly schedules.
 * @returns ISO day or undefined at the end of the calendar.
 */
export function next(
  start: string,
  after: string,
  frequency: string,
  interval: number,
  weekdays: number[],
): string | undefined {
  const origin = index(start);
  const first = Math.max(origin, index(after) + 1);
  if (frequency === "weekly") return weekly(origin, first, interval, weekdays);
  if (frequency === "daily") return format(origin + Math.ceil((first - origin) / interval) * interval);
  return monthly(origin, first, frequency === "yearly" ? interval * 12 : interval);
}

/**
 * Show a bounded list, including the first eligible day and an inclusive stop.
 * @param rule - Validated user schedule.
 * @param after - Already generated through this date, if editing.
 * @returns Up to five upcoming ISO days.
 */
export function upcoming(rule: Rule, after?: string): string[] {
  const { start, stop, frequency, interval, weekdays } = rule;
  const result: string[] = [];
  let cursor = after;
  if (!cursor && (!weekdays.length || weekdays.includes(weekday(index(start))))) result.push(start);
  while (result.length < 5) {
    cursor = next(start, cursor ?? start, frequency, interval, weekdays);
    if (!cursor || (stop && cursor > stop)) break;
    result.push(cursor);
  }
  return result;
}

/**
 * Identify materializable dates without changing the generation cursor.
 * @param series - Current series state.
 * @param day - Local today.
 * @returns True when an automatic batch or manual continuation can make progress.
 */
export function missedDate(series: Series, day: string): boolean {
  if (series.ended || series.rule.missed !== "all" || series.through >= day) return false;
  const first = upcoming(series.rule, series.through)[0];
  return !!first && first <= day;
}
