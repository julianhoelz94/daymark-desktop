# Device workspace restoration

The startup picker never chooses a repository from layout data. After the user opens or unlocks a file, the [host](../../native-core/src/session/tabs.rs) derives a private directory from the SHA-256 digest of the repository ID, history ID and canonical path. A renamed file or a copy at a different location starts with a separate workspace. Renaming a meeting retains its ID and selection.

## One editable layout per repository

The first writable window receives `layoutEnabled` and any valid layout once, on its first successful tab check. The host refuses layout writes from other windows. A detached window receives only its tab transfer and any unclaimed draft checkpoints. Closing the primary window leaves secondary windows usable. The next fresh open after all windows close can restore the primary layout again. Daymark never reopens separate windows from untrusted device data.

The [layout store](../../native-ui/layout-store.ts) collects view changes after 400 ms and flushes before close. A separate [draft checkpoint](tabs.md#local-checkpoints) follows typing after 350 ms. The host leases each draft to one live window. The renderer joins a recovered draft to the matching tab ID once. If the record selection differs, the draft's selection takes precedence. Unmatched drafts reappear separately, including drafts left by a detached window. Typed input received while the initial check is pending takes precedence over moving focus.

## Format and failure handling

The [device writer](../../native-core/src/session/tabs/device.rs) stores a version 1 envelope with `version`, `scope` and `data`. The scope must match the directory digest. Each complete value is staged privately, flushed and renamed in the same directory. For a protected owner encryption happens before any file is written. A readable owner writes readable device data. No repository transaction, backup, journal entry or sync request contains layout state.

- `workspace.layout` contains a [version 1 layout](../../native-core/src/session/tabs/layout.rs) with the ordered tabs, active ID, unique pinned IDs and optional second tab ID. Tabs have canonical UUIDs, a view, topic and record selection, optional split reference, calendar options and cursor state. Cursor state includes text selection and direction, scroll offsets and the archive toggle. Draft maps must be empty. The host checks bounds, dates, distinct IDs and references. The limit is 64 tabs and 256 KiB serialized.
- A draft uses its tab UUID and a `.json` extension. Existing unwrapped drafts remain readable after filename and content checks. The next acknowledged write upgrades the envelope. Each scope allows up to 128 outstanding draft files across windows and 64 MiB total on disk. A failed write leaves the previous checkpoint intact.
- A missing layout starts normally. An invalid layout returns `layoutDamaged` alongside recoverable drafts. A damaged or undecryptable checkpoint raises `draftDamaged` on the first successful check per window. Healthy drafts, revision updates and tab transfers still arrive. The bad file remains unclaimed and untouched. If its tab appears in a valid layout, the host reopens the saved position with a fresh tab UUID and updates the active, split and pinned references together. This keeps future edits separate from the damaged text. An inaccessible profile or an aggregate quota violation still blocks recovery. Recovery covers acknowledged writes. A forced stop can lose subsequent edits.
- The device profile stores the capture shortcut separately as one of `space`, `j` or `y`. Tab checks share that setting across open windows. No file names, identities or capture contents enter the preference.

## Display removal

The [desktop worker](../../src-tauri/src/controller/screens.rs) checks native work areas every five seconds, independently of tab focus. It skips minimized, hidden and full-screen windows. A reachable title bar needs 96 × 16 physical pixels on one available work area. If the title bar is unreachable, Daymark centers the window on the work area with the largest remaining overlap, preferring the first usable area on ties. It requests a smaller client size if necessary, subject to platform minimums. A temporary lack of monitors defers the adjustment. Monitor coordinates stay in memory.

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test layout --test tabs` for ownership, limits, encrypted reopening and damage handling. The [placement tests](../../src-tauri/src/controller/screens/placement.rs) cover negative coordinates, monitor removal, title bars, gaps and missing displays. Desktop qualification still requires unplugging a display with a detached window on real Windows and macOS systems.
