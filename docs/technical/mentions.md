# Repository-scoped inline references

The [keyboard guide](../user/mentions.md) covers insertion and return navigation. The [picker](../../native-ui/mention-picker.ts) listens on the active text field. A word boundary followed by an at sign starts completion. The field keeps focus. Composition, dismissal and ordinary typing preserve uncommitted text. Choosing a result replaces only the verified range and sends a normal input event. Meeting autosave waits during selection and while a dialog is open.

## Storage

A reference is literal text in its existing field. The generated marker starts with `@[Proof]` immediately followed by an address enclosed in parentheses. For example, a generated task address is `daymark://8208fa05-a692-4d33-bcf5-5f2d10d87fa0/task/d0dc5651-914c-4179-87a3-97911f38c93b`.

The three address components are repository ID, kind and record ID. A point or reply appends its meeting ID for deletion review. A note uses its meeting ID with the separate kind `note`. The current target supplies the display name. The saved fallback fits one line of up to 72 Unicode characters. A closing bracket in the fallback becomes its full-width equivalent. Editing or copying keeps the address visible and removable. The same transaction, undo record, draft checkpoint and synchronization rules apply as for the containing text.

## Navigation

The [parser and index](../../native-ui/mention-data.ts) use only the committed workspace. The [renderer](../../native-ui/mention.ts) creates text and local buttons. It checks repository, kind and identity again at activation. It never requests an external URL, opens a different file or resolves a missing ID by name. An independent recovery copy has a new repository ID, so inherited references display their fallback. Ordinary closed-file transfers retain the original identity.

A recoverable deletion opens the exact timeline comparison. Checked recovery remains a separate choice. Expired, unavailable, foreign and read-only deleted targets have no action. The index deduplicates repeated references within one source field. It distinguishes meeting titles, notes, decisions, points, replies, tasks and pending Inbox entries. Filing uses the resulting text field or the retained Inbox body for a snippet resource. The index never scans arbitrary binary attachments. Opening a text snippet reads just its verified payload.

[Unit tests](../../tests/mentions.test.ts) exercise stale references, cancellation, recovery, filing, selection and two repositories. The [offline workflow](../../tests/workflow/mentions.spec.ts) follows both directions after a rename and restart.
