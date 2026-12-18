/** @file Local English consent, status and recovery text for optional remote backup. */
/** Provider-specific remedies, including deliberate backup-only fallback. */
export const remoteLabels = {
  remoteDownloaded: "Download verified and saved. Use Open protected file with the matching key.",
  remoteOpen: "Remote backups",
  remoteProtection:
    "Every remote copy is encrypted. Keep your recovery key separately. Only committed changes are included. Estimated first upload · {size} KiB plus encryption overhead.",
  remoteNoKeys:
    "In File protection, create or load transfer keys before uploading or verifying a download. You can connect and look for copies now.",
  remoteDav: "WebDAV",
  remoteDrive: "Google Drive",
  remoteEndpoint: "HTTPS collection URL",
  remoteUsername: "Username (optional)",
  remoteFolder: "Application folder",
  remoteDavInfo:
    "Test a disposable file in this folder. With a username, choose a UTF-8 application password file in the next dialog. This stores access on this device.",
  remoteDriveInfo:
    "A system browser will ask for access to files created by or shared with Daymark. Choose a unique folder name. Daymark creates the folder if needed.",
  remoteTest: "Test and connect WebDAV",
  remoteAuthorize: "Connect Google Drive",
  remoteActive: "Contacting the provider…",
  remoteStop: "Cancel transfer",
  remoteManual: "Encrypted · manual backups only",
  remoteScheduled: "Encrypted · scheduled every {hours} h",
  remoteQualified: "Conditional writes verified. Enable two-way sync separately.",
  remoteBackupOnly:
    "Backup only. This server did not pass conditional writes. Keep old versions here and manage space yourself.",
  remoteFind: "Find other versions",
  remoteVerify: "Verify and download",
  remoteCandidate: "Unverified · {name}",
  remoteRecovery:
    "Choose a new file. After verification, use Open protected file with the matching key. You can disconnect before opening.",
  remoteDisconnect: "Disconnect",
  remoteDisconnectAsk:
    "Stop future deliveries and remove stored access? Copies stay on the provider. Disconnect before switching accounts.",
  remoteAutomatic: "Schedule while open",
  remotePending: "One unfinished version is waiting. Retry sends that exact copy.",
  remote_busy: "Wait for the other action to finish or cancel it first.",
  remote_url: "Enter a full HTTPS folder URL without a password, query or live object name.",
  remote_schedule_review:
    "Schedule paused for this copy. Check the file, account and folder before enabling it here.",
  remote_changed:
    "The destination changed in another window. Reopen Remote backups and review the account and folder.",
  remote_missing: "No matching destination or version. Check the folder and refresh.",
  remote_paired: "Disconnect WebDAV sync before removing this destination.",
  remote_cancelled: "Transfer stopped. Review the destination before retrying.",
  remote_unavailable: "The provider did not respond as expected. Check connectivity and retry.",
  remote_incomplete:
    "Verification failed. Keep the last working copy and check the remote file before retrying.",
  remote_auth: "Access expired or was rejected. Disconnect and reconnect with the correct account.",
  remote_space: "Storage is full. Free space at this destination, then retry.",
  remote_denied: "Permission denied. Check consent and folder permissions before reconnecting.",
  remote_weak:
    "A strong version tag is missing. Use dated backups and review the server before syncing.",
  remote_race: "Another writer changed this version. Review the remote state before retrying.",
  drive_ambiguous: "Several application folders have this name. Choose a unique folder name.",
  drive_account:
    "Drive returned a different account. No backup was sent. Reconnect with the intended account.",
  drive_configuration:
    "This build has no Drive application registration. Choose a local backup or WebDAV.",
} as const;
