# Week grouping and single-task edits

The [projection](../../native-ui/week-days.ts) groups by **occurrence ID and ISO day**. The task owns a topic, title, priority, focus, attachments and meeting links. Each occurrence has its own status, planned dates, optional deadline and original series key. Two instances of one series stay separate even if every displayed label matches. Editing recurrence rules and moving a batch are outside this workflow.

| State on a date  | Visible result                    | Allowed scheduling actions                                                      |
| ---------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| Plan only        | One planned card                  | Drag or choose Move. Add or remove individual days in task details.             |
| Deadline only    | Tinted Due card listing all plans | Choose Plan. Use the deadline field to move or clear the deadline.              |
| Both             | One card with both labels         | Moving the plan leaves a Due card behind. Editing the deadline leaves the plan. |
| Neither anywhere | Unscheduled list                  | Open task details to add a first plan or deadline.                              |

The initial anchor uses the local calendar. Day arithmetic uses UTC noon and YYYY-MM-DD values without time-zone conversions. Monday starts each week. The workday filter only affects visibility. Each column counts unique cards and each role independently. A card with two roles contributes one to each of the three totals.

[Week edits](../../native-core/src/meetings/week.rs) use a version 1 write with kind `week`. The edit contains exactly `taskId`, `occurrenceId`, `field` and `value`. The host checks both IDs together. Each request changes one field and retains a retry receipt. Unchanged values leave the revision alone.

| Field           | Value and scope                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| plan, unplan    | Add or remove one ISO day on this occurrence.                                                                                            |
| deadline        | ISO day or explicit null to clear.                                                                                                       |
| status          | One occurrence status from the schema.                                                                                                   |
| priority, focus | Task priority 0 through 3 or a Boolean flag.                                                                                             |
| attach, detach  | One bounded PNG in base64 or the exact saved hash to unlink. The receipt contains only the digest. Unlinking preserves stored resources. |
| delete          | Explicit true marks the whole task deleted. The snapshot hides its occurrences and links.                                                |

A drag or keyboard move uses the existing `move` command. The inverse moves the destination back unless it was already planned, in which case it adds only the removed source. Undo requires the same visible revision. A stale write cannot override another window. See [calendar tests](../../tests/week.test.ts), [native tests](../../native-core/tests/week.rs) and [time-zone workflow](../../tests/workflow/week.spec.ts).

Week uses a compact, solid card for each projected occurrence with four pixels of white space between adjacent tasks. Planned and unscheduled cards use the stored topic color for a narrow leading border that follows both corners and a light solid background. The title uses a darker version of the same hue for contrast. A visible topic label keeps the grouping readable without color. A fine divider sits in each column gap below the weekday labels. Splitting each horizontal gap across adjacent task rows preserves full day widths for paging and drop targets. Meeting links display a short date within the same year. Full dates, relationship types and meeting titles remain in the accessible name and tooltip. The longest day determines the grid height. The [layout test](../../tests/workflow/layout.spec.ts) checks the position of unscheduled work, title width, tab height and text scaling. Focus reveals the same controls as hover. Coarse pointers keep controls in flow.
