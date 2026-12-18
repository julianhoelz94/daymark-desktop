/** @file English names and guidance for history, meeting corrections and recycle. */

/** Labels shared by the toolbar, comparison and keyboard shortcuts. */
export const timelineLabels = {
  timelineOpen: "History and recycle bin",
  timelineRecent: "Recent changes",
  timelineMeeting: "Meeting history",
  timelineComplete: "Complete meeting",
  timelineCompleted: "Completed {time}",
  timelineRemove: "Delete meeting",
  timelineDeleteWarning:
    "Move this meeting and its replies to the recycle bin for {days} days? Linked tasks stay in place.",
  timelineConfirmDelete: "Move to recycle bin",
  timelineDraft: "Save or discard your pending edits before restoring or deleting work.",
  timelineBin: "Recycle bin",
  timelineEmpty: "No changes yet.",
  timelineNoDeleted: "The recycle bin is empty.",
  timelinePolicy: "Days to keep future deletions",
  timelinePolicyHelp:
    "Applies to new deletions only. Existing removal dates and backup schedules stay the same.",
  timelinePolicySave: "Apply period",
  timelineExpiry: "Permanent removal {time}",
  timelineGroup: "Restore deletion · Revision {revision}",
  timelineReview: "Compare revision {revision}",
  timelineBefore: "Before",
  timelineAfter: "After",
  timelineCurrent: "Current",
  timelineAbsent: "Not present",
  timelineBlank: "Empty",
  timelineUndo: "Undo this change",
  timelineUndone: "Undone",
  timelineRestoreBefore: "Restore earlier wording",
  timelineRestoreAfter: "Restore this version",
  timelineOlder: "Older changes",
  timelineAction: "Revision {revision} · {action}",
  timelineOrigin: "Record {target} · Device {device} · Change {change}",
  timelineReviewAgain: "Review latest changes",
  timelineReviewOutdated: "Newer changes are saved. Review them before restoring this version.",
  timelineLaterEdits: "This change has newer edits or has already been undone.",
  timelineRestoreHint: "Only the fields shown will change. Restoring adds a new revision.",
  timeline_conflict:
    "This version changed, expired or depends on a missing item. Review the current record and its links before trying again.",
} as const;
