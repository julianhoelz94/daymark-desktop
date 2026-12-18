# Meeting and planning commands, version 1

Use this contract to test a client or storage adapter against one set of rules. The first workflow reads a repository, captures an action and moves one planned day without changing its deadline.

The [TypeScript types](../../src/entities/commands.ts) define the JSON messages. The [reference handler](../../src/controllers/commands.ts) runs against an [in-memory repository](../../src/prototype/command-repository.ts). The [browser preview](architecture.md) still uses its original SQLite experiment. [Issue #11](https://github.com/julianhoelz94/daymark-desktop/issues/11) covers the command boundary. Native windows, durable storage and recovery across a restart still need separate tests.

Desktop schema 4 extends this envelope with [workflow edits and scoped history reads](workflow-parity.md). The portable browser demonstration covers the original subset.

## Start with the bound repository

The host calls `bindCommands(repository)` for the calling window. The returned function accepts one JSON request. Two windows on the same repository share the same revision and saved mutation results. Windows on different repositories have separate state.

- The host chooses the repository. Reject extra request fields such as `repositoryId` or a path. The response includes `snapshot.repositoryId` so clients can identify the result.
- Use stable lowercase UUIDv4 strings for repositories, topics, meetings, points, replies, tasks, occurrences and mutations. Match records by ID. Two meetings with the same title remain distinct.
- A revision is a nonnegative safe integer for the whole repository. An empty repository starts at 0. Read the current revision before writing. An unrelated write in another window can make a request stale.
- Every write requires `expectedRevision` from the last read or accepted change and a `mutationId` generated once for that intended change.
- Send calendar days as `YYYY-MM-DD` with years 0001 through 9999 and no time zone. Use English labels initially and display dates as **DD.MM.YYYY**. For example, show `2032-01-07` as **07.01.2032**.
- Store task status as `todo`, `in_progress`, `waiting`, `completed` or `not_relevant`. Translate status labels and error messages in the UI. Changing language never changes stored data.

## Run the examples

Run `npm test` from the project root to [replay these examples](../../tests/command-examples.test.ts) as part of the test suite.

To check an adapter manually, use one repository and run the three examples in order. Each JSON block is a test case. Send only `request` and compare the result with `success`. Then send `invalid` and expect `error`. The failed request leaves the previous snapshot unchanged.

Replace the placeholders before sending a request. Generate independent UUIDs for `$repository`, `$topic`, `$capture`, `$move` and `$invalid`. Start with `emptySnapshot(repositoryId, [topicId])`. Bind `$meeting`, `$task` and `$occurrence` to the new record IDs returned by capture. Reuse those IDs throughout.

### 1. Read the current snapshot

Omit `expectedRevision` to read the latest snapshot. Supply it when a caller must see a particular revision. A mismatch returns the current revision without returning any records.

```json
{
  "request": { "version": 1, "kind": "read" },
  "success": {
    "version": 1, "ok": true,
    "snapshot": {
      "repositoryId": "$repository", "revision": 0, "topicIds": ["$topic"],
      "meetings": [], "points": [], "replies": [],
      "tasks": [], "occurrences": [], "links": []
    }
  },
  "invalid": { "version": 1, "kind": "read", "expectedRevision": 1 },
  "error": {
    "version": 1, "ok": false, "error": { "code": "stale_revision" },
    "revision": 0, "retainDraft": true
  }
}
```

### 2. Capture a meeting and optional action

Provide a topic in the bound repository and a meeting title. Omit both `point` and `action` to save a meeting on its own. If present, a point requires `text` and an action requires `title`. Trim outer whitespace and reject blank text. Preserve line breaks inside a reply.

| Field | Effect |
| --- | --- |
| `point.reply` | Adds a reply to that point. A point can remain unanswered. |
| `point.agendaTaskId` | Creates an `agenda` link from the point to an existing task. The link's `replyId` is null. |
| `action` | Creates a new task, one occurrence and an `action` link to the meeting. Include the exact point and reply IDs when supplied. Missing targets are null. |
| `action.planned` | A list of calendar days. Remove duplicates and sort ascending. Omission gives an empty list. |
| `action.due` | One independent deadline. Omission or null means no deadline. |

The example creates a task without a reply, then accidentally reuses the mutation ID for a different meeting. The second request fails even though its revision is also stale.

```json
{
  "request": {
    "version": 1, "kind": "capture", "mutationId": "$capture", "expectedRevision": 0,
    "topicId": "$topic", "meeting": "Open studio",
    "action": {
      "title": "Check lighting",
      "planned": ["2032-01-05", "2032-01-02", "2032-01-05"], "due": "2032-01-07"
    }
  },
  "success": {
    "version": 1, "ok": true,
    "snapshot": {
      "repositoryId": "$repository", "revision": 1, "topicIds": ["$topic"],
      "meetings": [{ "id": "$meeting", "topicId": "$topic", "title": "Open studio" }],
      "points": [], "replies": [],
      "tasks": [{ "id": "$task", "topicId": "$topic", "title": "Check lighting", "status": "todo" }],
      "occurrences": [{
        "id": "$occurrence", "taskId": "$task",
        "planned": ["2032-01-02", "2032-01-05"], "due": "2032-01-07"
      }],
      "links": [{
        "kind": "action", "meetingId": "$meeting", "taskId": "$task",
        "pointId": null, "replyId": null
      }]
    }
  },
  "invalid": {
    "version": 1, "kind": "capture", "mutationId": "$capture", "expectedRevision": 0,
    "topicId": "$topic", "meeting": "Different meeting"
  },
  "error": {
    "version": 1, "ok": false, "error": { "code": "mutation_conflict" },
    "revision": 1, "retainDraft": true
  }
}
```

### 3. Move one planned day

Identify the task, occurrence, original day and destination day. The source must already belong to this occurrence. A move onto the same source day leaves the revision unchanged.

Here, moving Friday to Monday leaves a single Monday assignment because the same occurrence was already planned there. Under [A5](https://github.com/julianhoelz94/daymark-desktop/issues/30), keep any other occurrence on Monday, even when both belong to the same series. Keep the deadline, other plans and meeting links intact.

```json
{
  "request": {
    "version": 1, "kind": "move", "mutationId": "$move", "expectedRevision": 1,
    "taskId": "$task", "occurrenceId": "$occurrence",
    "from": "2032-01-02", "to": "2032-01-05"
  },
  "success": {
    "version": 1, "ok": true,
    "snapshot": {
      "repositoryId": "$repository", "revision": 2, "topicIds": ["$topic"],
      "meetings": [{ "id": "$meeting", "topicId": "$topic", "title": "Open studio" }],
      "points": [], "replies": [],
      "tasks": [{ "id": "$task", "topicId": "$topic", "title": "Check lighting", "status": "todo" }],
      "occurrences": [{
        "id": "$occurrence", "taskId": "$task",
        "planned": ["2032-01-05"], "due": "2032-01-07"
      }],
      "links": [{
        "kind": "action", "meetingId": "$meeting", "taskId": "$task",
        "pointId": null, "replyId": null
      }]
    }
  },
  "invalid": {
    "version": 1, "kind": "move", "mutationId": "$invalid", "expectedRevision": 2,
    "taskId": "$task", "occurrenceId": "$occurrence",
    "from": "2032-01-05", "to": "2032-02-31"
  },
  "error": {
    "version": 1, "ok": false, "error": { "code": "invalid_date" },
    "revision": 2, "retainDraft": true
  }
}
```

## Transaction and retry rules

1. Validate and normalize the JSON fields before applying a change. The caller keeps its unsaved text until success.
2. Check the mutation ID within the bound repository before checking freshness. A receipt records the normalized request and original successful result. Reusing the ID with different valid input returns `mutation_conflict`.
3. For a new mutation, validate the revision, record ownership and operation-specific rules. Reject the entire request if any check fails.
4. Commit the affected records, links, revision and receipt as one unit. Advance the revision once for a change, regardless of record count. A read never advances it. The reference keeps receipts in memory. A durable adapter must preserve this boundary across a crash.

If acknowledgement is lost, resend the original request including its original revision and mutation ID. For example, replaying the capture after the move returns its revision 1 snapshot and leaves the repository at revision 2. Never replace a newer view with an older receipt. Read again for current data. Use a fresh mutation ID for a new intent.

## Handling errors

Every failure includes `retainDraft: true`, the current revision and a stable error code. The response omits the draft. The UI can keep the input and explain the next action in the user's language.

| Code | Client action |
| --- | --- |
| `invalid_request` | Check required fields, types, UUIDs, extra keys and blank text. |
| `unsupported_version` | Use a mutually supported contract version before retrying. |
| `unknown_command` | Check the command name and version. |
| `invalid_date` | Correct the calendar day, for example 31 February. |
| `out_of_scope` | Recheck the bound repository and record IDs, including the task and occurrence pair. |
| `stale_revision` | Fetch the current view, preserve the draft and review the competing edit before resubmitting. |
| `mutation_conflict` | Recover the original request or start a new intent with its own ID. |
| `missing_plan` | Reload the occurrence and choose a source day that is still planned. |

## Moving beyond the preview

| Disposable browser experiment | Version 1 |
| --- | --- |
| `list` returns flattened task rows. | `read` returns a repository revision and separate records joined by ID. |
| A form requires a reply, a task, one plan and a deadline. | `capture` creates a meeting independently. A new task has an occurrence with zero or more planned days and an optional deadline. |
| The meeting row stores the reply and the task points to the meeting. | Points and replies have stable IDs. Agenda and action links retain their different meanings. |
| `move` overwrites the task's sole planned value. | `move` targets one source assignment on one occurrence. |
| A local exception signals failure. | A structured result supports draft retention, conflict review and replay. |

The [conformance tests](../../tests/commands.test.ts) exercise the reference contract. The [browser replay](../../tests/e2e/commands.spec.ts) checks the command workflow. Native window binding, durable receipts, recovery after interruption and real cross-platform runs remain separate milestones.

When extending a command, keep the existing version's valid inputs and defaults stable. Version 1 rejects unknown fields. For example, to add an incompatible scheduling field, define a new version, keep the version 1 decoder and run its existing examples against both adapters. Select a supported version before sending new fields. If the older version cannot express the requested change, explain the limitation and retain the draft.
