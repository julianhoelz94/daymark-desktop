# Tab transfer and draft recovery

A [tab](../../native-ui/tab-view.ts) holds navigation, topic, selected IDs, week options, cursor, scroll offsets and local form drafts. It shares the file's committed records. Switching tabs saves the active editor state first. Detaching passes that state to a fresh native window. Only the host chooses a recipient.

The tab strip shows each saved title or view name. The tooltip and accessible name include its position to distinguish repeated titles. Left and Right move keyboard focus, Home and End reach the first and last tabs, and Enter or Space activates a tab. When there is another tab to return to, the active tab has a separate × button. Closing an unsaved tab focuses **Keep editing** before the user decides whether to discard the draft.

## Ownership and refresh

The [session registry](../../native-core/src/session/tabs.rs) resolves the calling window to a canonical owner. A successful detach attaches the new label before its first read. A failed window build restores the sender's checkpoint ownership. Returning a tab requires its original parent to remain bound to the same file. Closing or changing files drops that window's transfer and subscription state. Closing a secondary window leaves the shared file open.

The [active workspace](../../native-ui/tabs.ts) checks its own revision every second and on focus or page resume. These checks use the same local queue as foreground commands. Only a higher head returns committed rows. There is no global event stream. A different file cannot receive the changed file's rows or event details. An old reply cannot lower the displayed revision. Modal operations, IME composition and preview suspend refresh. Closing the workspace removes the listeners and timer. **Refresh** requests a new saved snapshot directly.

A [form draft](../../native-ui/drafts.ts) keeps both its starting values and current input. A new snapshot updates untouched fields. A competing edit to the same field requires an explicit choice. Pinned destinations and source days cannot silently change. A write racing another commit retains its fields on rejection and reads the new revision. A retry after lost acknowledgement keeps its original mutation ID.

[Reply protection](../../native-ui/orphan.ts) checks suspended tabs in the same window before removal. If another window removes a reply, the affected tab shows the outstanding edit and any linked task draft above the current view, even when a different meeting is open. Copy each value separately. A staged PNG is available as its original Base64 text without decoding or displaying the image. If clipboard access fails, the field is selected for keyboard copying. Discarding the task also removes its pending PNG. Discarding a reply edit leaves the task intact. Neither draft is reassigned automatically.

## Local checkpoints

Typing schedules a checkpoint after 350 ms of inactivity. Before switching, transferring or closing natively, flush the latest tab. The [checkpoint store](../../native-core/src/session/tabs/checkpoint.rs) hashes the canonical path and both logical identities to separate same-name files and copies in the device profile. Each tab uses one canonical UUID filename. Publish a private staged file after sync. Recover each abandoned draft once per binding, excluding files claimed by other windows. Explicit discard or successful save clears the corresponding checkpoint when no edits remain.

Checkpoints contain plaintext input and may include staged PNG data. They stay outside the portable file and its backups. The limit is 8 MiB per tab. Moving or renaming the repository changes the scope. Recovery covers the latest acknowledged checkpoint. A forced stop between committing a record and clearing a checkpoint can leave an older draft for review. Review it against the saved record before submitting it again.

The [native lifecycle](../../src-tauri/src/controller/lifecycle.rs) defers a user close during a command, asks the renderer to flush, and destroys the window after acknowledgement. A failed flush leaves the editor open. User Quit takes the same route through participating windows. An unresponsive renderer or termination by the operating system still requires the recovery path. Saved layouts and monitor placement remain outside this workflow.

## Verification

Run the [session tests](../../native-core/tests/tabs.rs), [DOM tests](../../tests/tabs.test.ts) and [offline workflow](../../tests/workflow/desktop.spec.ts). The browser harness uses a serialized pipe to Rust and provides trusted labels for extra pages. Native window creation, OS quit, IME and WebView IPC require the separate platform checks.
