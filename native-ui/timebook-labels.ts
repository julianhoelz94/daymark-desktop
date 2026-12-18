/** @file Daily entry and opt-in focus commands. */
/** Localized reporting actions. */
export const timebookLabels = {
  hoursTitle: "Daily hours",
  hoursDate: "Report date",
  hoursToday: "Today",
  hoursYesterday: "Yesterday",
  hoursNone: "Unreported",
  hoursSaved: "Reported {total}",
  hoursInput: "Daily total (H:MM)",
  hoursHint: "Enter 0:00 to 24:00. Focus sessions never change this total.",
  hoursInvalid: "Enter hours and minutes, for example 7:30 or 0:00.",
  hoursReport: "Record total",
  hoursCorrect: "Correct total",
  hoursMode: "Remind me on this device",
  hoursElsewhere: "Another device handles reminders. Choosing a time moves reminders here.",
  hoursOff: "Off",
  hoursEvening: "Evening · 18:00–24:00",
  hoursMorning: "Next morning · 08:00–12:00",
  hoursDenied:
    "System notifications are unavailable. Daymark will remind you here while the file is open.",
  hoursNotice: "Report your hours for {day}.",
  hoursStart: "Start focus",
  hoursStop: "Stop focus",
  hoursResume: "Resume focus",
  hoursCurrent: "Focus in progress",
} as const;
