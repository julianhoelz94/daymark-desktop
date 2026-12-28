# How one action is saved

The [desktop picker](native-picker.md) opens a local SQLite repository without an account or network connection. Follow [a meeting action](../user/meeting-action.md) from the selected reply through a save, a planned date change and a restart. The [version 1 command contract](commands.md) defines the common request and retry rules. The desktop adds [native commands](native-meetings.md) for editing saved work.

## Native entry point

1. The [editor](../../native-ui/editor.ts) submits [agenda](agenda.md) changes as the user saves a meeting, a point and a reply. To create a task from that saved reply, the editor sends a separate request with `kind: "addAction"`, the meeting and reply IDs, task details and an optional PNG. If this save fails, the meeting and answer remain available.
2. The [bridge](../../native-ui/bridge.ts) sends the structured request to the [platform controller](../../src-tauri/src/controller.rs). Tauri supplies the originating window identity. The controller handles native dialogs and moves blocking work off the UI event loop. A pending dialog occupies only that window’s command slot.
3. The [session registry](../../native-core/src/session/mod.rs) routes the call to its [file owner](ownership.md). This prototype serializes commands across all open files. A large snapshot or backup can delay another file’s commands.
4. The [Rust service](../../native-core/src/meetings/mod.rs) validates the request. Inside a write transaction it checks the mutation receipt and expected revision. The [record writer](../../native-core/src/meetings/records.rs) resolves the reply’s point, meeting and [topic](topics.md). It creates the task, occurrence, action link and optional attachment. Activity, the next revision and the receipt commit with those records.
5. The editor displays the committed snapshot. A [plan move](week.md) identifies the task, occurrence and source day. Its deadline and original reply stay intact. The action and meeting views follow the same link in opposite directions, even after a rename or restart.

## Workspace navigation

[Commands and keyboard ownership](command-menu.md) covers contextual search, quick capture and inline references. [Schema 5](schema-v5.md) adds Inbox records. [Workspace restoration](workspace-layout.md) keeps views, named layouts and unfinished drafts on the device.

The [sidebar](../../native-ui/sidebar.ts) projects saved records from the active editor. It shares the current topic and date with the [weekly planner](../../native-ui/week.ts). The [month calendar](../../native-ui/month.ts) counts open occurrences once per planned day and tracks deadlines separately. Paging through months changes no stored data. Activating a day during a valid edit commits that paragraph before changing view. A failed write keeps the editor open.

The tab strip and file commands share one row. The [layout checks](../../tests/workflow/layout.spec.ts) cover both desktop widths, enlarged text, switching months and returning to the original document. [Offline assets](native-picker.md) include all font files.

## What survives a restart

| State | Owner and lifetime |
| --- | --- |
| Committed work | The [portable repository](portable-repository.md) holds records, resources, links, history and retry receipts. Transfer a closed file or a verified backup. |
| Views and unsent edits | [Tabs and windows](tabs.md) keep independent selections and drafts. They poll for newer committed revisions and retain conflicts for review. Acknowledged draft checkpoints stay in local app data. |
| Search | The [in-memory index](search.md) rebuilds from the current committed snapshot. Each editor and backup preview has its own search state. |
| Protection | [Scheduled backups](scheduled-backups.md) use local preferences and the [recovery service](native-recovery.md). The host keeps review tokens private and rechecks both logical IDs after replacement or upgrade. |
| Trial data | An optional [trial copy](trial-copy.md) has independent identities. The separate in-place rehearsal requires a verified rollback point. The separate [two-peer experiment](sync-trial.md) plays no part in opening or restoring files. |

## Transfer and recovery

The [transfer guide](transfer.md) distinguishes backup schedules, live connections, recovery decisions and migration. No provider is required for local work. The native host chooses paths, manages keys and validates the window and repository for each request. The renderer displays metadata and sends decisions. Remote services receive encrypted content only after opt-in. Connection metadata remains visible to the selected provider.

## Where tests belong

Use [Rust integration tests](../../native-core/tests/meetings.rs) for transactions, relationships and retries. Use [editor tests](../../tests/workspace.test.ts) for field behavior and recovery. Add a Playwright case when a change crosses the command boundary.

The [offline rehearsal](../../tests/workflow/pilot.spec.ts) runs the desktop UI against the Rust core through a [test pipe](../../tests/workflow/worker.ts). It checks same-title tasks across topics, a cross-topic reference, forced restart, an exact reply search and the week in another window. [Window workflows](../../tests/workflow/desktop.spec.ts) cover draft recovery and concurrent edits. Use disposable profiles and synthetic input only. These checks leave native windowing, operating system dialogs and WebView IPC to [platform verification](native-automation.md). Native results apply only to the tested revision. A single-platform check does not exercise cross-device transfer.

## Limits of the browser experiment

The [earlier preview](../../src/ui/window.ts) keeps work in memory. Its [entities](../../src/entities/action.ts), [controller](../../src/controllers/actions.ts) and [planning rules](../../src/services/planning.ts) exercise a small capture and move workflow. The [Node SQLite adapter](../../src/prototype/sqlite.ts) and [copy test](../../tests/e2e/offline.spec.ts) use a disposable schema. Keep user repositories out of this experiment. For desktop files use the [transfer guide](../user/move-a-repository.md).

The [review and export reference](portable.md) documents timeline queries, report preferences, measurements and the independent reader.
