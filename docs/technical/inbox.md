# Inbox filing transaction

A [quick capture](../user/inbox.md) and its later filing are two separate commits. Filing keeps the original idea and its stable ID. A single undo can return it to the pending list with the same body, timestamp and origin.

## Bind the destination

The [dialog](../../native-ui/inbox-write.ts) remembers the file name, repository UUID and revision shown when it opened. It checks the current window before sending, then checks the response before replacing its snapshot. The [native session](../../native-core/src/session/mod.rs) selects the file through the window's existing owner. A command cannot choose a path, open a fallback repository or acquire write access to a read-only copy.

The [service](../../native-core/src/meetings/inbox.rs) runs under an immediate SQLite transaction. It checks the submitted repository UUID against the open database **before** consulting a receipt. A mismatch returns `different_repository`. An unbound window, missing file or failed lock prevents the write. Two windows on one file share the same owner. A new command with an old revision returns `stale_revision`.

## Capture and file

Both commands use the [version 1 envelope](native-meetings.md) with `kind: "workflow"`, `feature: "inbox"`, `mutationId`, `expectedRevision` and an `edit` object.

| Edit      | Required fields                               | Native effect                                                                                                                                                            |
| --------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capture` | `kind`, `repositoryId`, `body`                | Insert a pending idea with a new UUID and a native UTC timestamp. Optional `originKind` and `originId` identify a live meeting, task or resource together.               |
| `file`    | `kind`, `repositoryId`, `id`, `topicId`, `as` | Require an unfiled idea and an active topic. Read the original text and origin from storage, create the destination below and set the filing identity on that same idea. |

Captures accept up to 65,536 UTF-8 bytes. Blank text and embedded nulls are rejected. Line endings, whitespace and inline references remain in the original body. A record removed later can leave an unavailable origin. It cannot redirect a link to another record with the same title.

| `as`       | Destination                                                                                                                                                                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `note`     | A new undated meeting with the complete idea in its note.                                                                                                                                                                                                   |
| `task`     | A new task with the complete idea as its title and one unscheduled occurrence.                                                                                                                                                                              |
| `resource` | A plain-text snippet in the topic library. Its exact bytes use the existing SHA-256 deduplication and validation path.                                                                                                                                      |
| `follow`   | The same task and occurrence plus an action link to the original meeting or a follow-up link to the original task. Recheck the live source even when filing into a different topic. A missing, archived or unsupported source cancels the entire operation. |

The note and snippet display titles use up to 120 characters from the first line of trimmed text. Control characters become spaces in those titles only. Snapshots expose `workflows.inbox.items` on schema 5, ordered by descending `createdMs` and then ID. Pending items have null `filedKind` and `filedId`. Filed items retain those two fields alongside the original `id`, `body`, `createdMs`, `originKind` and `originId`. This is portable repository content. History, receipts, backups and configured sync can contain the text.

## Retry, reverse and reconcile

- Cancelling before submission sends no write. A failed statement rolls back every new row, association, revision and receipt from that transaction.
- An uncertain acknowledgement requires an exact retry with the same mutation ID, body, choice and starting revision. Reuse with changed content returns `mutation_conflict`. A successful replay returns the original snapshot, even after an undo. Refresh from storage before presenting the current list.
- The [timeline](timeline.md) records `inbox.capture` against the idea and `inbox.file` against the destination. The immediate undo checks the acknowledged revision and destination, then submits a `timeline` workflow edit with `kind: "undo"`, `repositoryId` and `revision`. Reversal checks the group in reverse order. A conflicting later edit or repeated reversal fails without changing the idea. Shared snippet bytes stay available.
- Concurrent offline filings of the same idea have different destination IDs. [Reconciliation](reconcile.md) holds the whole competing action for review. The comparison includes withdrawal of the live competing destination and its links. A decision transfers the chosen group to the other device. Neither wall clocks nor matching titles choose the winner.

## Verification

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test inbox` using [the native toolchain](native-quality.md). The [generated cases](../../native-core/tests/inbox.rs) exercise window isolation, malformed input, a forced failure after destination creation, exact retries, reopen, undo, stale sources, byte preservation and offline competing filings.
