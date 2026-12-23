# Weekly plan moves and meeting references

## One gesture, one transaction

A v4 snapshot advertises the maximum selection size under `workflows.planner.limit`. A planned card is keyed by occurrence ID and ISO day. A deadline alone has no movable identity. The selection lives only in the rendered grid. A hover preview adds temporary drop targets over the original columns, preserving the drag source. A drop uses one date while a relative shift maps each original day independently with Gregorian date arithmetic.

```text
visible assignments → selected S → explicit targets D
                                        ↓
revision and ownership → validate every source
                                        ↓
saved plans P → (P − S) ∪ D → one journal entry
                                        ↓
checked undo ← reverse actual row changes
```

The versioned workflow request names feature `planner` and edit `move`. Each destination carries `taskId`, `occurrenceId`, `from` and `to`. The bound owner checks the expected revision and replay receipt. The planner rejects missing plans, deleted tasks, skipped occurrences, repeated source keys, invalid days and batches outside 1–500 before writing. It removes only S minus D and inserts D minus S, ignoring existing destination pairs. An overlapping shift retains its shared day. A collision with an unselected plan produces no destination insertion to reverse. No series rule, deadline or status is rewritten.

The timeline stores the actual deltas under one revision. The week shortcut prefers this editor's move, then a recent move from this device. A conflicting later occurrence edit leaves all rows intact and offers history review. Text fields keep native undo.

During a drag, holding a week arrow for 200 ms previews a new destination. Leaving the arrow or ending the drag cancels a pending preview. This lets users cross the other arrow on the way to a day.

## Explicit relationships

The projection exposes `meeting_task` through the tuple `(kind, taskId, meetingId, pointId, replyId)`. Submitted `unlink` edits call the role `relation` to distinguish it from the operation name. Both nullable components must be present. SQL compares each with `IS` and the transaction requires exactly one match. It leaves tasks, points, answers and plans intact. Removed meetings are excluded from live references until restored.

| Active roles | Weekly card |
| --- | --- |
| None | No link row |
| Agenda | Page icon for the selected question |
| Action | People icon for the originating reply or meeting action |
| Both | Separate icons with full accessible names |

The first two links are ordered by absolute distance from the card day. An expandable list holds the rest. The tooltip and accessible name identify the role, date and title. The contextual panel lists all references with their full captions and individual unlink commands. Display names and dates come from current records. Navigation verifies the meeting, point and reply chain. A missing target gives a recoverable message without trying another title.

Rust regression tests cover set equality, atomic failure, replay, conflicts, trash and restore. The offline workflow suite uses a disposable command host and two browser windows.
