# Milestone 3 offline workflows

Start with a synthetic repository. Open two windows on the same local file to exercise conflicts. Keep a verified backup before testing a schema upgrade. The Linux browser harness substitutes only the WebView transport for a local Rust process. It cannot certify packaged clipboard formats, platform dialogs, accessibility, notifications or file transfer. Those checks remain in [#65](https://github.com/julianhoelz94/daymark-desktop/issues/65).

## Rehearsal

| Issue | Exercise | Expected result |
| --- | --- | --- |
| #30, #39 | [Move plans](planner.md) and follow a renamed source | One reversible group, independent deadlines and stable task links |
| #31, #32, #57 | [Add suggestions, postpone and repeat](sessionbook.md) | Explicit selections, renewed consent on a conflicting answer, blank future agendas |
| #33, #34 | [Create related work and choose recurrence scope](taskflow.md) | Child visibility, independent follow-ups and stable occurrence keys |
| #35 | [Report yesterday after a focus session](timebook.md) | One corrected total and at most one reminder per device and date |
| #36 | [Paste, attach, copy and restore](resources.md) | Original bytes, deduplicated storage and independent reference removal |
| #37, #58 | [Inspect changes, undo and recover](timeline.md) | Selective recovery keeps unrelated edits and completed meeting identity |
| #38 | [Switch between task views](views.md) | The same occurrence drives board, daily, monthly and goal progress |

The recurrence calculator, scope confirmation and transaction logic are independently tested. Board and Today share the same projection. Month has separate layout and zoom logic. Goals and Review share links and progress calculation. These pieces ship together because they share one immutable database upgrade.

## Storage and commands

The [schema steps](../../native-core/src/storage/schema.rs) leave the first three SQL files unchanged. Schema 4 adds task relationships, series, meeting sources, resource references, daily totals, goals, history and retention. Its minimum reader and writer are both 4. An older reader cannot reliably hide recycled or skipped records. The [backup inventory](../../native-core/src/recovery/inventory.rs) hashes every workflow table, including otherwise invisible history rows. A protected upgrade compares default projections and verifies the candidate before exchanging files. It also executes the first workspace read on the staged result. A projection failure, including more than 10,000 resources or 50,000 live associations, keeps the original in place.

The [desktop owner](../../native-core/src/meetings/mod.rs) extends version 1. A read includes a `workflows` object for schema 4. Each feature has its own typed projection. A write supplies `kind: "workflow"`, a feature name, a feature-specific edit, the reviewed revision and a fresh mutation UUID. The owner checks retries before revision conflicts. A changed operation advances once, captures its row versions and returns the committed projection. A rejected change rolls back the entire group. Retrying an accepted request with the same mutation ID replays its receipt. Reusing an ID for different input fails.

History detail uses `timelineReview` with the reviewed revision and a query. Resource payload, explicit export and bookmark opening use window-bound host operations. A selected file path never comes from the WebView. A preview has no editor authority.

## Repeat the checks

Run `npm run check:all` in the [locked toolchain](native-quality.md). Supply `DAYMARK_WORKFLOW_SEED` to repeat the offline workflows and `DAYMARK_AGENDA_TIMING=1` for additional capture measurements. The [test harness](../../tests/workflow/worker.ts) uses disposable directories. Reopen files after a process restart and check IDs, links and contents. Compare the synthetic fixture choices with the [testing plan](../plans/daymark-testing.md).
