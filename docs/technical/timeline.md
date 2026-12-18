# Local history and selective recovery

[Undo](../user/timeline-undo.md), the [recycle bin](../user/timeline-recycle.md) and [meeting corrections](../user/timeline-corrections.md) implement #37 and #58. The [native service](../../native-core/src/meetings/timeline.rs) operates inside the same immediate transaction as the command, revision and retry receipt.

## Capture and review

The [journal](../../native-core/src/meetings/timeline/journal.rs) installs temporary SQLite triggers on a fixed set of application tables. The triggers collect old and new scalar rows, including generated occurrences and link changes. A successful command publishes one timestamped event with the host's device ID. Its revision identifies the change and affected record through the normal activity log. No-op edits, receipt replays and reminder delivery claims add no history entry. Event rows, [schema metadata](../../native-core/src/meetings/timeline.sql), receipt payloads and binary blobs never enter the trigger set.

An explicit save, a field commit on navigation or the editor's settled typing checkpoint ends a group. Individual keystrokes and draft checkpoints stay outside repository history. One batch plan move or linked task creation is one reversible group, including any associated occurrences, days, links and resource metadata. Shared bytes remain in the content-addressed store.

A regular snapshot includes 20 recent action headers. The [review query](../../native-core/src/meetings/timeline/review.rs) pages back by exclusive revision and optionally restricts results to a meeting, including edits to its answers. Comparison fetches a single group's before and after rows plus committed values at the reviewed head. The renderer never supplies prior row content or SQL.

## Reversal and correction

[Reversal](../../native-core/src/meetings/timeline/patch.rs) checks the expected head, previously undone revisions, exact current rows, touched occurrences, foreign keys and missing dependencies. Deltas run in reverse order. A conflict or unexpected cascade rolls everything back, including partially reversed rows. Unrelated actions may remain in place. On later moves, a fully reversed change and its inverse no longer block recovery. A reversed reminder preference must preserve the single designated device. The original revision stays immutable. The new revision records its source in `undo_of`.

The completion command goes through the active editor’s commit handler. Missing meeting and point owners expose their drafts for manual recovery. Meeting completion is an independent timestamp keyed by meeting ID. Explicit restoration can change only the reviewed meeting title, day, note, decision, question or reply text. It checks the comparison's exact head again and changes only the differing fields. A concurrent change requires a fresh comparison. Restoring content neither generates another meeting nor transfers any point. Existing point origins, series membership and task links keep their stable keys.

## Recycle lifecycle

The [bin](../../native-core/src/meetings/timeline/bin.rs) records an absolute UTC deadline at deletion, using the current policy of 1–3,650 elapsed days, initially 30. A meeting marker hides the discussion and its associations while allowing tasks to evolve. Task deletion, individual occurrence skips and removed replies enter the initiating action's group. Recovery checks the whole group, including the availability of referenced tasks. It never guesses a replacement from the display name.

At the deadline, both comparison and undo refuse recovery. The next committed user edit clears expired display names and live meeting, point, reply or deleted task text. Tombstones and referenced IDs remain for offline reconciliation. This is logical removal. Audit rows, retry receipts, shared resources and previous backups can still contain prior information. [Scheduled backup retention](scheduled-backups.md) is independent.

## Evidence

[Native tests](../../native-core/tests/timeline.rs) check failed groups, overlapping plan days, shared bytes, custom retention, the day before expiry, the exact boundary, identity and intervening writes. [UI tests](../../tests/timeline.test.ts) exercise shortcut precedence, explicit review and stale commands. The [offline workflow](../../tests/workflow/timeline.spec.ts) changes two plans, completes and corrects a meeting, restarts the worker, restores a version and checks the original backlink after an independent task edit. Set `DAYMARK_WORKFLOW_SEED` to replay the synthetic labels.
