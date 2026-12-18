# Inbox capture and filing controls

The [capture guide](../user/inbox.md) follows one idea from a saved meeting to a linked action. The [shortcut guide](../user/inbox-shortcut.md) covers the device-wide preference. The [transaction contract](inbox.md) describes the native mutation and its history.

## Shortcut ownership

The workspace key handler runs after focused controls. It skips busy windows, active dialogs, composition, mention selection and consumed events. `inbox-shortcut.ts` recognizes exactly one platform primary modifier, Shift and the selected key. Space is the default. J and Y are the only alternatives. Alt, a second primary modifier and autorepeat prevent capture. Daymark starts with only an in-app binding.

The Inbox settings control sends a single allowlisted key through the native tabs preference service. It changes the binding only after success. Other windows receive the setting through tabs checks. The preference contains no text, owner ID or path. The current binding appears in command discovery and on the capture button.

When the native host reports the optional `globalCapture` capability, a writable window can request system registration for this session. The checkbox sends the reviewed key and desired boolean. Registration disables changes to the key until the shortcut is released. Refusal leaves the previous setting intact. A `daymark-capture` notification opens the regular capture control only in the receiving window. The listener ignores event payloads, busy screens, composition and open modals. A locked or missing repository displays an instruction to open a writable one. No submission is automatic.

## Destination and recovery

`InboxSession` pins the displayed file name, repository UUID and revision when it opens. The renderer checks the active screen, owner identity and writable state again before submission and before adopting a result. The host chooses the repository from the invoking window. Every edit carries the original repository ID for comparison inside the native transaction. A stale revision prompts a fresh read and a new explicit confirmation. If the original record disappeared or its topic was archived, the composer states that the idea will have no linked source.

The composer accepts nonblank text up to 65,536 UTF-8 bytes without NUL. The source is a saved record ID. The draft stays with its original tab. Escape discards an unsent idea, and a failed write leaves the dialog open. The initiating control, selection direction and scroll offsets are restored on close, including after a redraw in the same workspace.

A lost acknowledgement retains the mutation ID, original revision and exact edit signature in the open dialog. Only an unchanged retry can use that receipt. After a successful retry, a separate read refreshes the UI because the receipt represents the original commit. Closing the dialog drops its transient retry state. Check the Inbox before re-entering an unconfirmed idea.

## Filing and undo

The list expands one idea at a time and shows sixteen more headers on request. Filing sends only the selected idea ID, destination topic, choice and repository ID. The host obtains the text and typed origin from storage. The UI renders references from captured text without interpreting markup. Opening the result beside the draft uses the recorded result kind and ID.

Immediate undo requires this dialog's acknowledged filing revision to match the current revision, action, result ID and local history device when present. It submits a repository-bound timeline undo. The original entry returns to the pending list with its original ID and body. A reopened list never guesses which historical filing the user meant to undo.

Focused synthetic regressions live in `tests/inbox.test.ts` and `tests/inbox-shortcut.test.ts`. They cover draft focus, conflicting chords, missing destinations, interrupted responses, repeated submissions, filing failures, undo and navigation.
