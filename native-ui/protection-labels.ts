/** @file Offline protection, key management and recovery guidance. */
/** No identity, passphrase or selected path forms part of a translated message. */
export const protectionLabels = {
  protectedCreate: "Create protected file",
  protectedOpen: "Open protected file",
  protectedManage: "File protection",
  protectedTitle: "Local encryption",
  protectedScope:
    "Daymark encrypts the saved file, including its attachments. Anyone with a valid key can read it. Content is visible while open. Local draft checkpoints also use these keys.",
  protectedSave:
    "Choose a new .daymark file, then save an opening key and a recovery key in two separate locations.",
  protectedWarning:
    "Save each key in a private folder only you can read. Keep the recovery key off this device and away from backups. Losing both ways to unlock means permanent loss.",
  protectedChoose:
    "Choose the protected .daymark file or downloaded copy. Then select its key. You can recover offline.",
  protectedCurrent:
    "This file and its manual backups are encrypted. Close every window for this file to lock it.",
  protectedReadable:
    "This local file is readable. Separate keys can protect remote backups and end-to-end transfers while the original stays readable.",
  protectedReady: "Transfer keys are available until the last window closes.",
  protectedWaiting:
    "Create transfer keys once, then load one of the saved keys when you reopen this file.",
  protectedPrepare: "Create transfer keys",
  protectedPrepareHint:
    "Save the opening key and recovery key separately. Use the same keys on authorized devices. Older backups still need their original keys.",
  protectedLoad: "Load transfer key",
  protectedLoadHint:
    "Choose a saved key belonging to the intended backup or paired devices. This replaces the current transfer key for all windows of this file.",
  protectedRotate: "Change both keys",
  protectedRotateHint:
    "Finish transfers and disconnect backups and sync first. Save two fresh keys. This replaces the keys for this file and future encrypted copies. Earlier copies can still be opened with the old keys. Revoke remote access separately.",
  protectedConvert: "Save protected copy",
  protectedConvertHint:
    "Choose an unused .daymark name. This saves an encrypted copy and leaves the current readable file unchanged.",
  protectedMethod: "Opening method",
  protectedNormal: "Opening key file",
  protectedPhrase: "Opening key with passphrase file",
  protectedRecovery: "Separate recovery key",
  protectedPhraseHint:
    "When prompted for the passphrase, choose a separate UTF-8 text file with one line of at least 12 characters. Store it apart from the opening key.",
  protectedProceed: "Continue",
  protectedCancelled: "Cancelled. Your current repository is unchanged.",
  protectedDone: "Protection settings updated.",
  protectedCopied: "Protected copy verified. The current file is still readable.",
  protectedDrafts: "Finish or discard pending edits before changing protection.",
  protection_key:
    "Could not unlock or verify the file. Check the key and passphrase, or choose the separate recovery key.",
  protection_unconfirmed:
    "The file was written, but Daymark could not verify it on disk. Keep both sets of keys. Reopen the file and check your latest changes.",
  protection_required:
    "Open encrypted files with Open protected file. For a readable file, create or load transfer keys in File protection.",
  protected_operation:
    "This operation is unavailable for a protected file. Use an encrypted backup or close the file.",
  protection_connected:
    "Finish transfers and disconnect backup and sync destinations before changing keys. To keep the current connection, load its original opening or recovery key.",
  protection_size: "Protection supports up to 256 MiB per file or transfer.",
} as const;
