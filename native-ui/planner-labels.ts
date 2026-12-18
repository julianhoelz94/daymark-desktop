/** @file Weekly selection, review and dated references. */
/** English copy shared by the planner and desktop message catalogue. */
export const plannerLabels = {
  plannerSelect: "Select plan for {name} on {day}",
  plannerCount: "{count} selected",
  plannerClear: "Clear selection",
  plannerDay: "Next day",
  plannerWorkday: "Next workday",
  plannerMove: "Move all to",
  plannerTarget: "Move {count} to {day}",
  plannerLimit: "Select up to {count} plans at a time.",
  plannerRange: "One of these dates is outside the calendar. No plans moved.",
  plannerMoved: "Moved {count} plans. Deadlines are unchanged.",
  plannerMerged: "Moved plans sharing a date now appear once. Deadlines are unchanged.",
  plannerRemove: "Remove from meeting",
  plannerConfirm:
    "Only this reference will be removed. The task, its dates, other meeting links and the meeting text will stay.",
  plannerMissing: "This meeting reference is unavailable. Check the bin or reopen the week.",
  plannerUndated: "Undated",
  plannerMore: "+{count} more",
} as const;
