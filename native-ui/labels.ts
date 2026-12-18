/** @file Local English resources for the desktop shell, including all host errors. */

import { inboxLabels } from "./inbox-labels";
import { layoutLabels } from "./layout-labels";
import { mentionLabels } from "./mention-labels";
import { commandLabels } from "./command-labels";
import { healthLabels } from "./health-labels";
import { migrateLabels } from "./migrate-labels";
import { reconcileLabels } from "./reconcile-labels";
import { remoteLabels } from "./remote-labels";
import { hostedLabels } from "./hosted-labels";
import { protectionLabels } from "./protection-labels";
import { connectLabels } from "./connect-labels";
import { viewsLabels } from "./views-labels";
import { timebookLabels } from "./timebook-labels";
import { sessionbookLabels } from "./sessionbook-labels";
import { taskflowLabels } from "./taskflow-labels";
import { resourcesLabels } from "./resources-labels";
import { timelineLabels } from "./timeline-labels";
import { plannerLabels } from "./planner-labels";
import { agendaLabels } from "./agenda-labels";
import { monthLabels } from "./month-labels";
import { weekLabels } from "./week-labels";
import { trialLabels } from "./trial-labels";
import { tabsLabels } from "./tabs-labels";
import { searchLabels } from "./search-labels";
import { scheduleLabels } from "./schedule-labels";
/** English is the required baseline. Never use localized labels as stored field values. */
export const english = {
  ...inboxLabels,
  ...layoutLabels,
  ...mentionLabels,
  ...commandLabels,
  ...viewsLabels,
  ...healthLabels,
  ...migrateLabels,
  ...reconcileLabels,
  ...remoteLabels,
  ...hostedLabels,
  ...protectionLabels,
  ...connectLabels,

  table_agenda_template: "Agenda templates",
  table_point_template: "Template sources",
  table_point_origin: "Postponed points",
  table_meeting_series: "Recurring meetings",
  table_task_edge: "Related tasks",
  table_task_series: "Recurring tasks",
  table_occurrence_skip: "Skipped occurrences",
  table_timeline_event: "History entries",
  table_timeline_delta: "Change details",
  table_meeting_done: "Completed meetings",
  table_recycle: "Recycle bin",
  table_recycle_policy: "Retention settings",
  table_resource_format: "Attachment formats",
  table_meeting_resource: "Meeting attachments",
  table_note_resource: "Note attachments",
  table_goal: "Goals",
  table_goal_task: "Goal links",
  table_task_estimate: "Estimates",
  table_daily_hours: "Daily totals",
  table_hours_reminder: "Hours reminders",
  table_focus_session: "Focus sessions",
  table_hours_notice: "Delivered reminders",

  ...timebookLabels,
  ...sessionbookLabels,
  ...taskflowLabels,
  ...resourcesLabels,
  ...timelineLabels,
  ...plannerLabels,
  tabBoard: "Board",
  tabToday: "Today",
  tabMonth: "Month",
  tabReview: "Review",
  tabGoals: "Goals",
  dismissPanel: "Close panel",
  outdatedView: "This file changed in another window. Review the updated records and try again.",
  workflowData: "Workflow records",
  ...agendaLabels,
  ...monthLabels,
  ...weekLabels,
  ...trialLabels,
  ...tabsLabels,
  ...searchLabels,
  ...scheduleLabels,
  toggleSidebar: "Toggle sidebar",
  myTasks: "My tasks",
  quickFind: "Quick find",
  findShortcut: "Ctrl K",
  macFindShortcut: "⌘ K",
  filterTopics: "Filter meetings and tasks by topic",
  topicMore: "Show more",
  allTopics: "All topics",
  manageTopic: "Topic settings",
  topicColor: "Topic color",
  changeTopicColor: "Change color for {topic}",
  topicCustomColor: "Custom color",
  topicBlue: "Blue",
  topicRed: "Red",
  topicGreen: "Green",
  topicYellow: "Yellow",
  topicSky: "Sky blue",
  topicPink: "Pink",
  topicTeal: "Teal",
  topicUp: "Move up",
  topicDown: "Move down",
  topicArchive: "Archive topic",
  topicUnarchive: "Restore topic",
  topicArchived: "{title} (archived)",
  topicDestination: "Save in topic",
  topicCollision:
    "Two or more topics share this name. Short IDs distinguish them until you rename one in Topic settings.",
  topicUnavailable: "This topic is archived. Restore it to add work.",
  duplicate_topic: "That name is in use. Choose another or restore the existing topic.",
  showWeek: "Week",
  topicUpdate: "Save name",
  topicEdit: "Topic name",
  brand: "Daymark",
  mode: "Local only",
  heading: "Choose a repository",
  status: "Keep your meetings and tasks in one local file.",
  "create-label": "Create repository",
  "create-detail": "Start with an empty .daymark file.",
  "open-label": "Open repository",
  "open-detail": "Use a .daymark file on this computer.",
  "restore-label": "Restore backup",
  "restore-detail": "Review a saved copy before restoring.",
  newWindow: "New window",
  fileOptions: "File options",
  planDrag: "Drag {day}",
  planMonday: "Move to Monday {day}",
  planUndo: "Undo move",
  refresh: "Refresh",
  backup: "Back up",
  preview: "Preview backup",
  close: "Close",
  upgrade: "Upgrade with backup",
  readOnly: "Read only",
  safety: "Safety backup saved at {location}",
  verifiedAt: "Verified revision {number} · {time} · {location}",
  unavailableTime: "Time unavailable",
  revision: "Revision {number}",
  summary: "{meetings} · {actions}",
  meetingOne: "{count} meeting",
  meetingMany: "{count} meetings",
  actionOne: "{count} action",
  actionMany: "{count} actions",
  addTopic: "Add topic",
  topic: "Topic",
  topicName: "New topic name",
  getStarted: "Create your first topic",
  topicHint: "Give related meetings and tasks a home. Enter a topic name to get started.",
  meetings: "Meetings",
  actions: "Actions",
  newMeeting: "New meeting",
  newTask: "New task",
  meetingTitle: "Meeting title",
  point: "Agenda point",
  reply: "Reply",
  saveMeeting: "Save meeting",
  rename: "Rename",
  noPoint: "No agenda point",
  noReply: "No reply",
  fromReply: "Action from this reply",
  linked: "Linked actions",
  task: "Task title",
  imageHint: "Paste one PNG up to 1 MiB in the task title to attach it.",
  pendingPng: "PNG ready to save with this action.",
  removePng: "Remove image",
  removedPng: "Image removed from the draft.",
  invalidPng: "Paste a single PNG file up to 1 MiB.",
  replacePng: "Remove the current image before pasting another.",
  imageDetails: "PNG attachment",
  imageSize: "{size} bytes",
  imageDigest: "SHA-256",

  plan: "Plan for",
  chooseDay: "{field} · Open calendar",
  dateHint: "DD.MM.YYYY",
  deadline: "Deadline",
  dates: "Both dates are optional. Moving a plan leaves its deadline unchanged.",
  saveAction: "Create action",
  saveTask: "Create task",
  planned: "Planned",
  unscheduled: "No plan",
  noDeadline: "No deadline",
  moveFrom: "Move from",
  choosePlan: "Choose a planned day",
  moveTo: "Move to",
  move: "Move plan",
  source: "Go to original reply",
  sourceMeeting: "Go to meeting",
  empty: "No meetings or actions in this topic.",
  noTopics: "No topics in this repository.",
  missingPoint: "Enter an agenda point for this reply.",
  saved: "Saved",
  refreshed: "Refreshed",
  restored: "Saved an independent copy.",
  backupInfo: "Verified offline preview",
  repository: "Source repository",
  location: "Source file",
  created: "Backup time",
  comparisons: "Changes if replaced",
  records: "Records",
  destination: "Choose a new file location when saving a copy.",
  target: "Replacement target",
  saveCopy: "Save independent copy",
  cancelPreview: "Cancel preview",
  replace: "Replace open repository",
  confirmReplace: "Back up and replace",
  replaceWarning:
    "Daymark will back up the open file, then replace later changes. Saved drafts can return as recovered drafts. Unsaved input may be lost.",
  copyWarning:
    "Opening the copy closes the original. Saved drafts can return when you reopen the original. Unsaved input may be lost.",
  closeWarning: "Closing will discard unsaved drafts.",
  confirmClose: "Discard and close",
  confirmCopy: "Save and open copy",
  cancel: "Cancel",
  goBack: "Return to the open repository to review your drafts.",
  changeSummary: "{name} · {added} added, {removed} removed, {changed} changed",
  topicTable: "Topics",
  pointTable: "Agenda points",
  replyTable: "Replies",
  occurrenceTable: "Occurrences",
  planned_day: "Planned days",
  meeting_task: "Meeting links",
  resource_blob: "Embedded files",
  resource: "Resources",
  task_resource: "Task resources",
  change_record: "Changes",
  revisionTable: "Revisions",
  mutation_receipt: "Saved operations",
  missing_file: "File missing. Locate the original and try again.",
  invalid_path: "Choose a local file with the correct extension.",
  already_exists: "That file already exists. Choose a new name.",
  storage_error: "Could not finish. Check the drive and file permissions, then try again.",
  locked: "The file is in use by another process. Close it there and try again.",
  read_only: "This file is read only. Save a copy in a writable location.",
  interrupted: "Keep the repository and its journal together. Preview a verified backup to recover.",
  corrupt: "The file is damaged. Preview a verified backup.",
  unsupported_format: "Choose a supported Daymark file.",
  incompatible_reader: "Open this file with a compatible version of Daymark.",
  identity_changed: "The file has changed on disk. Check the original before reopening.",
  empty_file: "This file is empty. Choose an existing repository or create a new file.",
  busy: "Another operation is in progress. Try again when it finishes.",
  no_repository: "Reopen the repository before continuing.",
  no_preview: "Select a backup to preview again.",
  repository_busy: "Close other windows using this file and try again.",
  preview_required: "Preview the backup again before continuing.",
  host_unavailable: "Open Daymark Desktop to work with local files.",
  invalid_request: "Check the fields and try again.",
  invalid_date: "Enter a valid day in DD.MM.YYYY format.",
  unsupported_version: "Use a compatible version of Daymark.",
  unknown_command: "This action requires a compatible version of Daymark.",
  out_of_scope: "Refresh and check that these records still exist.",
  stale_revision:
    "Another window saved changes. The view has refreshed. Review your draft before saving again.",
  mutation_conflict: "This save conflicts with an earlier one. Refresh and review your changes.",
  missing_plan: "Refresh and choose an existing planned day.",
  backup_failed: "Backup failed. Check the chosen folder or try another location.",
  invalid_backup: "Verification failed. Choose an intact backup.",
  recovery_io: "Check access to the selected source and destination and retry.",
  insufficient_space: "Free disk space at the destination and try again.",
  destination_exists: "Choose an unused destination. No file was replaced.",
  source_changed: "The source changed. Preview it again before continuing.",
  target_changed: "The target changed. Refresh and preview the backup again.",
  different_repository: "These repositories differ. Save an independent copy.",
  incompatible_writer: "Use a compatible version of Daymark to edit this file.",
  unsafe_path: "Choose a separate local destination outside the live repository.",
  upgrade_unavailable: "A safe upgrade is unavailable. Leave the original intact.",
  upgrade_read_failed:
    "The upgraded file could not be opened. Your original is unchanged. Keep it and the safety backup.",
  publish_failed: "Could not publish the verified file. Check the destination before retrying.",
};

/** Keys shared by resource overrides and visible labels. */
export type Label = keyof typeof english;
let labels: Partial<typeof english> = {};

/**
 * Collect substitution names in a translation independently of their order.
 * @param message - Local message to validate.
 * @returns Sorted placeholder names including repeated occurrences.
 */
function placeholders(message: string): string {
  return (message.match(/\{\w+\}/g) ?? []).sort().join();
}

/**
 * Select the local resource bundle without changing the calendar convention.
 * @param locale - BCP 47 language tag.
 * @param translations - Bundled overrides, with fallback to English for omitted keys.
 * @throws If an override changes the English placeholders.
 */
export function language(locale: string, translations: Partial<typeof english>): void {
  for (const key of Object.keys(translations) as Label[]) {
    if (placeholders(translations[key]!) !== placeholders(english[key])) throw Error(key);
  }
  labels = translations;
  document.documentElement.lang = Object.keys(labels).length ? locale : "en";
}

/**
 * Format a local label. Replacement text may contain literal dollar signs or braces.
 * @param key - English message identifier.
 * @param values - Values to substitute, never markup.
 * @returns Display text for this locale.
 */
export function text(key: Label, values: Record<string, string | number> = {}): string {
  return (labels[key] || english[key]).replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
}

/**
 * Apply localized text and the matching language hint to a visible element.
 * @param node - Text-only element.
 * @param key - Required English resource key.
 */
export function label(node: HTMLElement, key: Label): void {
  node.lang = labels[key] ? document.documentElement.lang : "en";
  node.textContent = text(key);
}

/**
 * Choose the English singular or plural for the current number of records.
 * @param group - Visible list name.
 * @param amount - Number of records.
 * @returns Count with a translated noun.
 */
export function count(group: "meetings" | "actions", amount: number): string {
  const singular = group === "meetings" ? "meetingOne" : "actionOne";
  const plural = group === "meetings" ? "meetingMany" : "actionMany";
  return text(amount === 1 ? singular : plural, { count: amount });
}

/**
 * Present an ISO calendar date without converting it through a time zone.
 * @param iso - Stored year-month-day value.
 * @returns German calendar day.
 */
export function calendarDay(iso: string): string {
  return iso.split("-").reverse().join(".");
}

/**
 * Render a snapshot instant in local time.
 * @param time - Milliseconds since the Unix epoch, if available.
 * @returns Calendar date and 24-hour time.
 */
export function dateTime(time: number | null): string {
  if (time === null) return text("unavailableTime");
  const value = new Date(time);
  const [day, month, hour, minute] = [
    value.getDate(),
    value.getMonth() + 1,
    value.getHours(),
    value.getMinutes(),
  ].map((n) => String(n).padStart(2, "0"));
  return day + "." + month + "." + value.getFullYear() + " " + hour + ":" + minute;
}

/**
 * Keep unexpected exceptions out of the interface.
 * @param error - Rejected desktop operation.
 * @returns Local remedy for a recognized error.
 */
export function errorMessage(error: unknown): string {
  const key = error instanceof Error ? error.message : "";
  return text(Object.hasOwn(english, key) ? (key as Label) : "storage_error");
}
