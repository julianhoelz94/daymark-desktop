# Keyboard capture and meeting edits

The [keyboard guide](../user/write-meeting-notes.md) walks through two questions, two replies to the first, a note and a decision. A committed result has one unanswered question. Use only disposable profiles and generated text in tests.

## Storage and command boundary

Send a version 1 write with `kind: "agenda"` and an `edit` object. The [meeting service](native-meetings.md) owns the envelope, stale-revision check, receipt lookup and atomic commit. Retry the original request including its nested values, revision and mutation ID. [Agenda edits](../../native-core/src/meetings/agenda.rs) reject unknown keys and validate parent IDs in the bound repository.

| Nested kind | Required fields | Optional fields and outcome |
| --- | --- | --- |
| `create` | `topicId`, `day` | `title` or the displayed date. The service also accepts a `point` with `text` and an optional first `reply` in the same commit. |
| `point` | `meetingId`, `text` | Supply `pointId` to edit the question. On creation only, `agendaTaskId` references existing work even in another topic. |
| `movePoint` | `meetingId`, `pointId`, `direction` | Move up or down by one position using `up` or `down`. Endpoint moves are no-ops. |
| `reply` | `meetingId`, `pointId`, `text` | Omit `replyId` to append. Include it to update exactly that answer. |
| `removeReply` | `meetingId`, `pointId`, `replyId` | Remove the specified answer. A source for linked work returns `reply_linked`. |
| `note`, `decision` | `meetingId`, `text` | Change just the named field. An empty string clears that field. |

The date is a local calendar day in `YYYY-MM-DD` form. An omitted title uses `DD.MM.YYYY`. The [desktop editor](../../native-ui/agenda.ts) commits the meeting first. Each subsequent point and reply is a separate edit. The service rejects whitespace-only point or reply edits and stores the original valid text including indentation and newlines. A point awaits a reply exactly when it has no nonblank saved answer. Discussion order uses point position then row order. Answers retain insertion order. Renaming and reordering keep the same record IDs and task origins.

## Focus and recovery

The meeting has one active writing area. Ctrl or ⌘ with 1, 2 or 3 selects the point, note or decision editor. Pressing Enter on a new question opens a reply under that question. Enter on a new answer leaves focus there for the next answer. At the start or end of the field the arrow keys move between questions or to a new point. Pressing Enter on a saved reply edits that answer. Selecting **Create action** explicitly binds the task form to that reply’s ID. Selecting the meeting title opens the separate `rename` command.

[Form bindings](../../native-ui/agenda-fields.ts) keep each pending edit under a stable form ID and owner. Enter saves outside composition. Shift+Enter leaves line insertion to the textarea. The [automatic save](../../native-ui/agenda-input.ts) waits for 1,100 ms of inactivity, skips unresolved conflicts and keeps the text selection after acknowledgement. Enter flushes the note and advances to the decision. Enter there advances to a new point. Inactive sections display saved text or a pending local edit. Escape cancels the pending timer and leaves unfinished text available as a draft.

Committed content belongs to the portable repository. [Tab checkpoints](../../native-ui/tabs.ts) retain unsent values separately on this device. A failed submission leaves its draft available in the active window. Verify an interrupted transaction with the [native rollback tests](../../native-core/tests/agenda.rs), then check focus, paste and composition with [the DOM tests](../../tests/agenda.test.ts).

~~~sh
cargo test --locked --manifest-path native-core/Cargo.toml --test agenda
npx vitest run tests/agenda.test.ts
npm run test:workflow
~~~

## Measure creation

The [offline workflow](../../tests/workflow/agenda.spec.ts) marks Enter on the title and measures to focus in **Add point** after a durable commit. It logs the scenario seed, dataset size and elapsed milliseconds. The initial dataset has one topic and no existing meetings. No template or suggestion lookup runs during capture. A separate scenario waits for a committed note revision without pressing Enter, stops the worker, reopens the file and links an edited reply to a new action.

Set `DAYMARK_AGENDA_TIMING=1` before running the workflow for a local baseline. After the keyboard scenario reopens, it adds 20 blank meetings using the same profile. The starting dataset has one meeting, two questions, two replies and no tasks. The report includes the median and p95 in milliseconds, plus the number of existing meetings for each run at or above one second.

Repeat on each target platform, recording revision, OS, WebView, clock, CPU, RAM, sample size, median and nearest-rank p95. The goal is under 1,000 ms at p95. Report slow runs with meeting, point and task counts. Cloud browser measurements through the Rust test pipe cover local behavior. Windows and macOS timing and screen-reader verification remain deferred. For the latter, use the platform reader to confirm the order of the heading, note, first question and both replies, second unanswered question and decision.

## Keyboard access in the reading view

A slash outside inputs focuses the first writing command. Typing in a paragraph or composing with an input method leaves the slash untouched. The three writing buttons expose their existing Control and Command accelerators. Date and repeat icons keep their localized names and keyboard focus. The short-window layout reserves space above the status bar for the writing commands.

The editor uses the same local DM Sans family as Week. Headings, question numbers and the date use weight and size for hierarchy. The inline composer inherits the displayed line height so that editing preserves the note layout. The decision label remains visible without its colored background.
