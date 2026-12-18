# Native meeting and planning commands

A saved reply can produce a planned action without changing its meeting. A single relationship carries both navigation directions through a rename, a date change and a restart.

## Send a command

The window sends `{ kind: "execute", command }` through the local host. The host chooses the repository from the calling window and checks write authority. [The command service](../../native-core/src/meetings/mod.rs) accepts only the command and that connection. It returns a snapshot on success or a stable error code on failure. The native host adds file metadata to successful snapshots. The UI keeps unsaved fields on failure.

Use [version 1](commands.md) for `read`, `capture` and `move`. The native adapter supports the four commands below, plus [topic management](topics.md), [document edits](agenda.md) and [weekly planning](week.md). Every write includes `version: 1`, `kind`, a fresh lowercase UUIDv4 `mutationId` for the intent and `expectedRevision` from the last accepted snapshot. Omit unused optional fields. Unknown keys are rejected at every level.

| Kind | Additional fields | Effect |
| --- | --- | --- |
| `topic` | `title` | Create the first or another topic. A new repository has none. |
| `rename` | `meetingId`, `title` | Update the display title while keeping the same meeting ID. |
| `addAction` | `meetingId`, `replyId`, `action`, optional `imagePng` | Find the exact reply under this meeting. Derive the point and topic, then create the task, occurrence, action link and optional attachment. |
| `task` | `topicId`, `action` | Create an ordinary task and occurrence without linking a meeting. |

For an atomic capture with a reply, send `capture` with `topicId`, `meeting` and `point: { text, reply }`. After saving, take `meetingId` and `replyId` from the returned records. Send `addAction` with those IDs and, for example, `action: { title: "Check lighting", planned: ["2032-01-02"], due: "2032-01-07" }`. Carry the returned task and occurrence IDs into `move` to change `2032-01-02` to `2032-01-05`. The deadline stays on 7 January.

The [snapshot query](../../native-core/src/meetings/snapshot.sql) includes `topics` with `id` and `title` alongside `topicIds`. Topics and points follow their saved positions. New meetings, tasks and replies appear last. Planned days are unique and ascending. Follow an `action` link by `taskId` to reach its meeting, point and reply. Use the same link in reverse to locate the task. An `agenda` link references existing work discussed at a point and has no reply ID.

## Attach one clipboard image

Only `addAction` accepts `imagePng` at the command's top level. Send standard padded base64 without a data URL prefix, name or path. The decoder bounds the encoded input before allocating bytes. It checks the PNG signature and a decoded length of 57 through 1,048,576 bytes. This check identifies a candidate only. The service treats the contents as opaque and never interprets pixels. An invalid attachment rejects the complete intent with `invalid_request`.

The same action transaction saves the bytes once per SHA-256 digest, a new resource in the meeting's topic and a task reference. A failed attachment link rolls back the new work. The snapshot's `images` array contains only `taskId`, lowercase hexadecimal `hash` and byte `size` per attachment. The normalized request records `imageSha256`. Image data stays out of receipts. Retry using the original `imagePng` and mutation ID.

## Retry safely

1. [Validate and normalize](../../native-core/src/meetings/request.rs) before opening a transaction. Trim outer whitespace, preserve line breaks and apply the same date defaults as `capture`.
2. Begin an immediate SQLite transaction for a write. Look up the mutation receipt before checking the revision. An identical normalized request returns its original snapshot, even after restart. A changed request using the same ID fails with `mutation_conflict`.
3. Check freshness and record ownership. A stale revision yields `stale_revision`. A mismatched meeting and reply or task and occurrence yields `out_of_scope`.
4. [Apply the change](../../native-core/src/meetings/records.rs), add one activity record and advance one revision. A repeated title or same-day move stores only a receipt. A move still requires a valid source assignment.
5. Save the normalized request and original snapshot in the receipt and commit. If writing the link or the receipt fails, the entire new change rolls back. Previously saved notes remain intact.

If acknowledgement is lost, resend the original request including its revision and mutation ID. Keep any newer view and read again for current data. After a stale revision, review the competing change before submitting a fresh intent. Full snapshots in receipts can grow quickly in a large repository. This prototype keeps them to support exact replay.

## Verify the service

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test meetings` from the project root. [The integration tests](../../native-core/tests/meetings.rs) port the [command conformance cases](../../tests/support/command-cases.ts) to temporary repositories. One test terminates a child process after the actual action link insert. It recovers a separate copy and checks the last saved reply with no partial action. Unsaved fields in the window are outside this crash guarantee. Other tests inject link and receipt failures, drop an acknowledgement, check duplicate titles and replies, and compare persisted identities and calendar days after reopening. These tests run without a desktop window.
