# Reusing and carrying forward agenda points

The [meeting workflow](../../native-core/src/meetings/sessionbook.rs) runs inside the existing [command transaction](../../native-core/src/meetings/mod.rs). Version 4 adds the [catalogue, citations, provenance and series](../../native-core/src/meetings/sessionbook.sql). Writes use the version 1 mutation envelope with `kind: "workflow"`, `feature: "sessionbook"` and one `edit`. The workspace exposes `workflows.sessionbook` on current repositories. Older previews retain their existing reading path.

## Templates and task suggestions

An empty catalogue contains no defaults. The snapshot projects catalogue entries in display order. It reads no suggested task matches. The [point editor](../../native-ui/agenda-fields.ts) defers the existing manual task selector until use or draft restoration. [Suggestions](../../native-ui/sessionbook-templates.ts) runs a Unicode-normalized local search on demand using the current meeting’s topic. Closing the picker writes nothing.

| Edit | Storage effect |
| --- | --- |
| `template` | Create or edit `templateId` with title, guidance and category. Title and guidance require nonblank content. Category may be empty. Each field allows up to 16,384 UTF-8 bytes and excludes NUL. The first version is 1. Only changed wording or category advances the version. |
| `moveTemplate`, `archive` | Reorder active neighbours or remove an entry from suggestions. Archived records remain readable. The [catalogue reader](../../native-core/src/meetings/sessionbook/catalogue.rs) skips malformed rows individually. |
| `suggest` with `meetingId` and `taskId` | Resolve a live task in the meeting’s current topic with at least one open, unskipped occurrence. Append its title and one ordinary agenda relationship. |
| `suggest` with `meetingId` and `templateId` | Append the current question and store its immutable version, title, guidance and category in `point_template`. Subsequent point edits and catalogue changes are independent. |

## Explicit postponement

The [review dialog](../../native-ui/sessionbook-postpone.ts) selects one point or initially checks only unanswered points. A nonblank reply counts as an answer. Notes and decisions do not participate. It sends `postpone` with source `meetingId`, one to 256 ordered `points` containing `pointId` and `includeAnswered`, and exactly one of `destinationId` or `create` with `topicId`, `title` and `day`.

The owner validates the expected revision under an immediate write lock. On a stale revision the dialog reloads live records, preserves the selected identities, drops previous answer approvals and requires confirmation again. A new reply is shown beside an unchecked consent box. A closed or deleted target requires another choice. Cancellation writes nothing. The [service](../../native-core/src/meetings/sessionbook/postpone.rs) independently rejects answered points without consent, self-transfers, mismatched parents, duplicate transfers and closed or deleted destinations.

Destination creation, all selected points, citation copies, links, history and the receipt commit together. Original points, answers and task links stay at the source. Each new point has a unique ID, an immediate source and the original root. A unique root and destination pair prevents duplicate copies through an intermediate meeting. The original meeting also rejects a return to the root. Unchanged retries use the original mutation ID and reviewed revision.

## Dates and series

[Repeat meeting](../../native-ui/sessionbook-series.ts) previews up to 52 upcoming daily, weekly, monthly or yearly dates. The [service](../../native-core/src/meetings/sessionbook/series.rs) checks `repeat` against the saved meeting date and validates the ordered subset of requested dates with the shared [Gregorian calculator](../../native-core/src/meetings/taskflow/calendar.rs). Skipped dates preserve the original anchor. Each selected day creates a new, empty meeting. No background job extends the finite series. The series ID, original day and cadence are recorded independently of each meeting’s editable day.

A `reschedule` edit changes only one meeting’s day, including on a completed meeting. Task deadlines, planned days, discussion identities, series slots and carryover references remain stable. The topic and title can coincide across the series.

## Regression evidence

[Service tests](../../native-core/tests/sessionbook.rs) cover SQLite statement tracing, corrupt entries, retries, stale decisions, atomic rollback, original dates and closed destinations. [Editor tests](../../tests/sessionbook.test.ts) exercise keyboard selection, cancellation, stale reviews and disabled commands. The [offline workflow](../../tests/workflow/sessionbook.spec.ts) uses synthetic data, two browser windows backed by the same Rust process and a forced restart. Desktop WebView and operating system input remain separate native checks.
