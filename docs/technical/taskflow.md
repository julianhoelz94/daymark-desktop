# Task relationships and recurring occurrences

## Identity and status

The task UUID owns the topic, focus, priority, links and optional recurrence rule. The occurrence UUID owns status, plans and an optional deadline. A task is open while any live occurrence is open. The common closed predicate is status in `completed`, `not_relevant`. Open work includes `todo`, `in_progress` and `waiting`. The weekly projection can display closed dated cards without charging them to workload.

A `task_edge` can name either a structural parent or a followed task. Both foreign keys point to stable identities. Only newly allocated tasks receive edges, precluding cycles through the command interface. Structural traversal still detects corrupt cycles and bounds a single review at 10,000 descendants. A hidden flag controls display only. Closed parents no longer hide open children.

## Atomic decisions

The workflow dispatcher first checks the mutation receipt and repository revision. A transition then recomputes sorted affected task IDs inside the transaction. An outdated preview is rejected. Completion visits open descendants through closed ancestors. Already closed rows retain their status. Promotion detaches only live direct children. Follow-ups are outside the tree. Repeating children continue after completion. Cascading deletion requires a second, matching list of series IDs before ending them.

The timeline journal records one reversible group per command, including generated successors, visibility, promotions and deletion markers. The transaction distinguishes a skipped date from removal of the task. Only removal allows deletion or promotion of children. A recycled occurrence retains its key through `occurrence_skip`. A task with no remaining occurrences is soft-deleted. Checked undo refuses conflicting changes.

## Calendar policy

The task UUID doubles as series identity. The original ISO date is the occurrence key, unique within the series. A move changes only `planned_day`, whose primary key is the occurrence UUID and day. Two distinct occurrences on one day therefore stay separate. The first instance keeps any existing assignments and deadline. New instances receive only the cadence date.

The pure Rust Gregorian calculator and TypeScript preview use Monday-based weeks and clamp each month or year from the original anchor. The interval is 1 through 9,999. A stop date is inclusive. Local today is captured as a date on the client and travels with the intent. Neither calculator consults time-zone offsets.

The default mode retains one outstanding instance. When the last open instance closes, generation advances past the later of today and the accounting cursor. The every-date mode catches up through today in batches of at most 128 dates. A writable screen checks on open, after a render and at local midnight. Only one automatic continuation runs per series and editor per day so a long gap cannot trigger unlimited writes. Further batches require the explicit command under Repeat settings. Changing to every-date mode starts after already accounted dates. Neither mode deletes or merges previously generated work. Every closure generates at most one successor. Ending stops generation and preserves previously closed instances. The mutation receipt, original-key uniqueness and revision guard prevent duplicates across retries and competing windows.
