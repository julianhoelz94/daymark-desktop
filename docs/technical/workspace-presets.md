# Named layouts on this device

The primary writable window can save up to eight named arrangements for the current file. A layout contains tab order, navigation state, selection, split and pins. Each tab must have empty form and image maps. Unsaved content remains in its independently managed draft checkpoint.

## Window boundary

The native session derives the profile directory from the repository ID, history ID and canonical path. The first eligible tab check establishes primary layout authority. Every preset operation checks that authority and revalidates the live writable owner. A preview, second window, detached tab or different repository cannot act on the original window's presets.

The existing `tabs` operation accepts these closed `edit` objects. Renderer requests cannot supply file paths, target windows or storage slots.

| Kind           | Other fields     | Result              |
| -------------- | ---------------- | ------------------- |
| `presets`      | None             | `{items: string[]}` |
| `savePreset`   | `name`, `layout` | Updated names       |
| `loadPreset`   | `name`           | `{layout}`          |
| `deletePreset` | `name`           | Remaining names     |

Names are sorted, exact and case-sensitive. A matching save replaces its slot even at capacity. The native validator accepts 1–64 Unicode scalar values and rejects surrounding whitespace, control characters, invisible direction controls, path separators and the names `.` and `..`. Loading only returns navigation data. Activation must preserve draft ownership and allocate fresh tab IDs for nonlocal tabs, including their pin and split references.

## Storage and recovery

The native host chooses numbered `.preset` files. Labels never become path components. Each record uses the existing versioned, scoped device envelope and a 256 KiB serialized size limit. A save validates the entire arrangement and flushes a staged file before renaming it. The automatic restart layout, draft checkpoints, repository, backups and synchronization journal remain separate.

For a protected file, the host encrypts each record including its name before staging. A digest scoped to the current pair of public recipients distinguishes key generations. Opening and recovery keys see the same saved layouts. Rotating both keys starts a fresh set. Earlier slots stay encrypted under the previous pair.

An invalid envelope, wrong scope, misplaced slot, duplicate name or invalid arrangement returns `preset_damaged` and blocks changes to that collection. Daymark leaves existing slots and draft files untouched. An absent label returns `out_of_scope` and adding a ninth label returns `preset_limit`.

## Verification

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test presets` with disposable profiles. The tests exercise restart with an unfinished draft, window and copy isolation, name limits, upsert and deletion, damaged records, export boundaries, encrypted reopening and key rotation.
