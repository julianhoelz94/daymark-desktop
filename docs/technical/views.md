# Task projections and goal progress

[Board and Today](../../native-ui/views-board.ts), [Month](../../native-ui/views-month.ts), [Goals](../../native-ui/views-goals.ts) and [Review](../../native-ui/views-review.ts) project the committed snapshot. Opening or resizing a view never mutates tasks. The [view guide](../user/views.md) describes the filters.

## Identity and counting

The [projection](../../native-ui/views-data.ts) joins tasks, occurrences and topics by ID. One row represents one live occurrence. A task may have several recurring occurrences. A date represents the union of plan and deadline roles, so the same occurrence appears once on a given date. The two role counts can exceed the number of unique occurrences. Work with no dates remains on Board. Sort by ascending deadline, undated last, then occurrence ID.

Board, Today and Month share the topic filter and closed-state preference. The combined filter includes active topics only. Completed and not relevant are closed. Hiding a subtask changes card visibility only. Today counts open occurrences with either role on the selected day. Its overdue total counts all open deadlines before that day in the topic scope. Each open occurrence contributes its task estimate once per day, even for a deadline-only card. Missing estimates have their own count.

Review shows all statuses in the selected topic filter. Repository-wide goals use every current occurrence of explicitly linked tasks, including hidden or archived work. The numerator is completed occurrences. The denominator excludes not relevant occurrences. A goal with no eligible work reports zero of zero. No descendant or follow-up contributes implicitly.

## Persistence and editing

The [workflow](../../native-core/src/meetings/views.rs) accepts create, link, remove and estimate edits in the normal receipt and revision transaction. [Three tables](../../native-core/src/meetings/views.sql) hold goals, unique goal/task links and optional integer estimates from 0 to 1440 minutes. Null clears an estimate. A repeated membership or estimate creates no new revision. Recycling a task hides its links and estimate until recovery. Removing a goal cascades to its membership rows only.

Each [card](../../native-ui/views-card.ts) preserves the exact occurrence key for keyboard status changes, task actions, date controls and linked meeting navigation. Compact month buttons expose the same controls after selection. Role labels accompany tint. Zoom changes row heights only. Month and Week share an ISO anchor and occurrence ID. A weekend selection opens the seven-day week.

Month keeps navigation, date entry and zoom above the grid. The selected card opens beneath its calendar week. One tab-local disclosure can be active at a time. Escape, the close control or a second activation restores the exact button by date and occurrence ID. Closing the disclosure retains the selection for Week. Board, Today and Review keep the native status control, move explanations behind a named information button and omit empty priorities and redundant topic captions.

## Verification

Run the [Rust tests](../../native-core/tests/views.rs), [projection tests](../../tests/views-data.test.ts) and [control tests](../../tests/views.test.ts). The [offline workflow](../../tests/workflow/views.spec.ts) changes one occurrence from Week, follows it across each projection, checks narrow layouts at 200% text size and reopens its goal after an abrupt restart. Use `DAYMARK_WORKFLOW_SEED` to replay the generated title.
