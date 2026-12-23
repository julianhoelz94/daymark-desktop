# Keyboard navigation and workspace commands

The [command menu](../../native-ui/commands.ts) belongs to one mounted workspace. Closing the workspace removes the menu and invalidates its captured targets. Opening it does not change the rail, selected topic, stored query or drafts.

## Key ownership

| Context | Keys | Owner |
| --- | --- | --- |
| Active workspace | Ctrl+K or ⌘K | Commands, including with a collapsed sidebar |
| Command input | ↑, ↓, Enter, Shift+Enter, Ctrl/⌘+Enter | Selection, current record, second view, new tab |
| Empty command input | ? | Searchable keyboard reference |
| Dialog | Escape | The front dialog or its current subview |
| Active workspace | Ctrl/⌘+Shift+Space by default | [Quick capture](inbox-ui.md), with optional [system registration](global-capture.md) |
| Saved meeting | Ctrl/⌘+1, 2, 3 | Point, note, decision |
| Writing | @, ↑, ↓, Enter, Escape | [Reference suggestions](mentions.md) while open |
| Tab strip | Ctrl/⌘+Shift+P, Ctrl/⌘+Shift+backslash, F6 | Pin, second view, switch panes |
| Document | Ctrl/⌘+Z | Text control, week or timeline according to focus |

Composition, repeated chords, mixed primary modifiers and handled events stay out of workspace routing. The active dialog owns its input. The [focus snapshot](../../native-ui/command-focus.ts) keeps selection direction and field scroll. A changed tab, revision or repository invalidates the action. Dismissing an old document cannot focus a replacement field.

## Result order and lifetime

Before typing, the menu shows [contextual actions](../../native-ui/command-actions.ts) and up to four recently visited meeting or task IDs held in this editor's memory. Titles resolve from the current snapshot. Deleted and archived visits are suppressed.

[Ranking](../../native-ui/command-results.ts) uses exact, prefix and substring groups. Commands retain contextual order within a group. The [sidebar index](search.md) supplies stable ID order with current-topic records first. The menu also checks local titles of resources and active agenda templates. A resource search reads no payloads. Each batch adds up to 40 visible options. The combobox keeps focus and reports its active option by ID. Display text is never executable.

## Persistence boundaries

[Schema 5](schema-v5.md) adds the portable [Inbox transaction](inbox.md). [Automatic workspace recovery](workspace-layout.md) and [named layouts](workspace-presets.md) stay in the device profile. The [window renderer](layout.md) restores drafts by tab ID. [The keyboard workflow](../../tests/workflow/productivity.spec.ts) exercises two different repositories named alike and a forced process stop. [Interrupted saves](../../tests/workflow/draft-retry.spec.ts) exercise replay after loss of a receipt.
