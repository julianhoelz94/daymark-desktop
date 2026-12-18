# Portable repository schema

This appendix defines the minimum relationships for [issue #14](https://github.com/julianhoelz94/daymark-desktop/issues/14). Use it to review a proposed SQLite migration. The [repository decision](portable-repository.md) governs opening, copying and recovering files. These are design requirements. The browser prototype still uses a disposable schema.

## What identifies a record?

One file owns exactly one `repository` row. Generate independent lowercase UUIDv4 values for the repository, its shared history and each new record, mutation and change. Identify a record outside the file by repository ID, record type and record ID. Inside the file, every foreign key resolves locally. Titles, dates, filenames and positions can change without rewriting links.

| Value | Meaning | Where it lives |
| --- | --- | --- |
| `repository_id` | Identifies the logical collection on every computer. | Portable file |
| `history_id` | Identifies the shared history created with the repository. Reconnect requires both IDs and a verified common base. | Portable file |
| `revision` | Orders commits in this file. Two offline copies can reach revision 8 with different edits. | Portable file |
| `change_id` | Identifies one immutable edit across copies, independent of commit order. | Portable file |
| `mutation_id` | Identifies one command intent and its retry result within this repository. | Portable file |
| `device_id` | Identifies an installation for pairing and delivery. Opening a copy never grants another installation's authority. | Device only |

## How records connect

Read each line from left to right. For example, a meeting can have many points. Each point belongs to one meeting. A task can originate at a meeting without a point or reply.

```mermaid
erDiagram
    repository ||--o{ topic : contains
    repository ||--|{ schema_history : records
    repository ||--|{ revision : orders
    revision ||--o| change_record : applies
    revision ||--o{ mutation_receipt : returns
    topic ||--o{ meeting : groups
    meeting ||--o{ point : contains
    point ||--o{ reply : receives
    topic ||--o{ task : groups
    task ||--|{ occurrence : schedules
    occurrence ||--o{ planned_day : assigns
    meeting ||--o{ meeting_task : references
    task ||--o{ meeting_task : references
    point |o--o{ meeting_task : locates
    reply |o--o{ meeting_task : locates
    topic ||--o{ resource : groups
    resource_blob |o--o{ resource : supplies
    resource ||--o{ task_resource : attaches
    task ||--o{ task_resource : uses
```

## Keys, indexes and deletion

The first key in each row is the primary key. An arrow names a foreign key. Parenthesized columns form a single key in the order shown. The direct children of `repository` also reference its single `repository_id`.

Enable and verify foreign key enforcement on every connection. Create the repository and revision 0 in one transaction, deferring the circular `head_revision` and `repository_id` references until commit. Use restrictive foreign keys for physical deletion. Check rules spanning multiple rows before committing.

| Table | Key and references | Additional constraints and lookup indexes | Deletion rule |
| --- | --- | --- | --- |
| `repository` | `repository_id`, `head_revision → revision` | Enforce a single row. Require `history_id`, schema version and minimum reader and writer versions. | Keep for the file's lifetime. |
| `schema_history` | `version` | One immutable row per applied migration in order, with checksum and application time. Match the repository's schema version to the last row. | Never rewrite applied migrations. |
| `revision` | `revision`, optional `change_id → change_record` | Start at 0. Require a unique change for each later revision. | Preserve every revision needed for replay or recovery. |
| `change_record` | `change_id` | Record the history, base versions, affected IDs, operation and deletion markers. Index affected IDs for history lookup. | Append only. Retain the evidence needed to reconcile offline edits. |
| `mutation_receipt` | `mutation_id`, `result_revision → revision` | Save the normalized request and exact original success result. | Keep across close, restart and retries. |
| `topic` | `id`, optional `parent_id → topic` | Index `(parent_id, position)`. Reject ancestry cycles. | Archive in place. Resolve dependents before purge. |
| `meeting` | `id`, `topic_id → topic` | Index `(topic_id, meeting_day, id)`. | Recycle with its points and replies. Preserve linked tasks. |
| `point` | `id`, `meeting_id → meeting` | Unique `(meeting_id, id)`. Index `(meeting_id, position)`. | Recycle with its replies. |
| `reply` | `id`, `point_id → point` | Unique `(point_id, id)`. Index `(point_id, position)`. | Preserve its point and siblings. |
| `task` | `id`, `topic_id → topic` | Index `(topic_id, id)`. A task can have its own series rule. | Recycle owned occurrences and plans as a group when deleting the whole task. |
| `occurrence` | `id`, `task_id → task` | Unique `(task_id, original_key)` for recurring instances. Index `(due_day, id)`. | Recycle one instance independently. Retain its original key to prevent regeneration. |
| `planned_day` | `(occurrence_id, day)`, `occurrence_id → occurrence` | Index `(day, occurrence_id)` for week ranges. | Removing one assignment preserves the occurrence and its deadline. Record the removal for undo. |
| `meeting_task` | `id`, `meeting_id → meeting`, `task_id → task`, optional point and reply below | Index `(meeting_id, kind, task_id)` and `(task_id, kind, meeting_id)`. Index point and reply IDs for direct backlinks. | Unlink only this relationship. Keep both endpoints. |
| `resource` | `id`, `topic_id → topic`, optional `hash → resource_blob` | Index `(topic_id, id)` and `hash`. Preserve type, title, original filename, media type and URL or text as applicable. | Recycle the metadata. Keep shared bytes. |
| `resource_blob` | `hash` | Use SHA-256 of the original embedded bytes. Verify the bytes and length before sharing or restoring a blob. | Purge only when every live and recoverable reference is gone. |
| `task_resource` | `(task_id, resource_id)`, `task_id → task`, `resource_id → resource` | Index `(resource_id, task_id)`. Use equivalent join tables for other owners, such as meetings. | Detach only this pair. |

### Meeting links

Use the [version 1 command semantics](https://github.com/julianhoelz94/daymark-desktop/issues/11). Check `(meeting_id, point_id) → point(meeting_id, id)` and `(point_id, reply_id) → reply(point_id, id)`. A reply requires a point. These constraints reject an answer borrowed from another point or meeting.

- **Agenda** links an existing task to a specific point. Require `point_id` and an empty `reply_id`. Allow one active agenda link per point and task.
- **Action** identifies the meeting where a task was created. Allow at most one active origin per task. Keep the exact point and reply IDs when available. Both can be absent.

Use separate unique indexes filtered by link kind and active state. A task can appear on an agenda and also have an action origin. Moving it to another topic preserves both links.

### Calendar and recurring tasks

Create one occurrence even for a one-off task. Keep status and a nullable deadline on each occurrence. For a single occurrence, project its status onto the version 1 task. A recurring occurrence retains its original series key when moved. Store all days as calendar dates in `YYYY-MM-DD` form.

For a week, query planned days and deadlines separately using the week start inclusive and the following week start exclusive. Combine matches by occurrence ID and day, retaining both reasons for display. Under [A5](https://github.com/julianhoelz94/daymark-desktop/issues/30), moving Monday onto an existing Wednesday plan for the same occurrence leaves one Wednesday plan. A second occurrence on Wednesday survives. Undo restores the previous set of assignments after checking for intervening edits.

## Commit and recovery boundaries

1. Validate the command against the bound repository. Check for an existing receipt before comparing revisions. Return its original result for the same normalized request. Reject a different request with the same mutation ID as `mutation_conflict`. Reject a new intent based on a stale revision as `stale_revision`.
2. Commit changed records, links, an immutable change, the new revision, the repository head and the receipt in one transaction. A successful no-op records its receipt at the current revision. Failure leaves no partial change.
3. Keep unsent work reconstructible from portable changes. Keep endpoints, credentials, local paths, delivery queues, acknowledgements, retry timers, cursors and window state on the device. After interruption, reconcile by change ID before resuming authorized delivery.
4. Give an independent copy fresh repository and history IDs. Rebind internal references and preserve unsent work for review. Start with a new baseline, no active inherited receipts and no inherited delivery authority.

Receipts can share immutable record versions. For example, a move can store the normalized command, result revision and response version, then reconstruct the original snapshot from the records at that revision. This avoids copying every unchanged meeting on each move. Retain the versions and ordering needed to reproduce the exact result.

### Recycle bin and purge

Mark deleted records with the deletion time, change ID and restore group. Hide them from active lists. Keep incoming links navigable to a recovery action. Restoring a group brings back only the records removed together. A task deleted independently stays deleted. If a dependency is missing, pause for review.

Under [C6](https://github.com/julianhoelz94/daymark-desktop/issues/37), allow restoration for **30 days** by default. Allow changes to this period independently of backup retention. Show each item's scheduled removal date.

Before permanent removal, check inbound links, retained versions, receipts, pending edits and offline recovery needs. Block purge while any dependency still requires the content. Retain deletion markers long enough to prevent an offline device from recreating deleted work. Until safe history compaction is defined, retain protected history and report deferred cleanup.
