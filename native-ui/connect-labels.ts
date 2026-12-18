/** @file Consent for the live WebDAV object, separate from historical snapshots. */
/** Visible checks and recovery messages, independent of server text. */
export const connectLabels = {
  fileEssentials: "Repository",
  fileAccounts: "Sync and accounts",
  fileCopies: "Backups",
  connectTitle: "Connect WebDAV sync",
  connectTarget: "Destination fingerprint",
  connectSize: "Current snapshot",
  connectCost:
    "Each sync may download and upload the full encrypted snapshot. Attachments and retries can increase data usage.",
  connectConsent:
    "Sync this history with the verified WebDAV location. Local edits will sync in batches. Historical backups stay separate.",
  connectEnable: "Enable sync",
  connectDone: "WebDAV connected",
  connectStopped: "Sync disconnected. Local changes are kept.",
  connectWorking: "Syncing changes…",
  connectChecked: "WebDAV checked. See Sync center for pending changes.",
  credential_unavailable: "Unlock the system credential store and try again.",
  sync_inactive: "Sync stopped. Open Sync center to reconnect.",
} as const;
