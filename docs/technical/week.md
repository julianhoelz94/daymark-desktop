# Week grouping and single-task edits

The [projection](../../native-ui/week-days.ts) groups by **occurrence ID and ISO day**. The task owns a topic, title, priority, focus, attachments and meeting links. Each occurrence has its own status, planned dates, optional deadline and original series key. Two instances of one series stay separate even if every displayed label matches. Editing recurrence rules and moving a batch are outside this workflow.

| State on a date  | Visible result                    | Allowed scheduling actions                                                      |
| ---------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| Plan only        | One planned card                  | Drag or choose Move. Add or remove individual days in task details.             |
| Deadline only    | Due flag with plans in Task info | Choose Plan. Use the deadline field to move or clear the deadline.              |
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

## Weekly layout

The header keeps navigation, paging and Undo visible when available. **Filters** groups topics, workdays, closed tasks and totals. Changing a filter restores focus to the disclosure. Hidden weekend counts remain visible on the board.

The grid reserves four pixels on each side of its one-pixel day dividers. Dividers and weekend shading begin below the weekday headings. Card margins preserve the full day widths for paging and drops. Stacked cards stay four pixels apart. The longest day determines where unscheduled work begins.

Each scheduled or unscheduled card has a two-pixel topic accent that follows the left edge and both five-pixel corner curves. A visible topic label complements the color. The completion and meeting icons keep 24-pixel targets at normal text size. Hover and focus reveal inline actions. Touch devices keep controls in flow.

The sidebar ends with the mini calendar. The file menu holds the repository name, counts, revision and version. The live region takes no space while idle, including in a split workspace.

Right click, Shift+F10 and **Task info** open the same occurrence’s contextual panel. It lists full dates and [meeting references](planner.md). Use [mentionText](../../native-ui/mention-data.ts) for the panel title, meeting captions and unlink confirmation so they follow the same local references as the card. The [layout test](../../tests/workflow/layout.spec.ts) checks both window widths, doubled text, filter focus, card geometry and panel bounds.
