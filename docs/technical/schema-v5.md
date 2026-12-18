# Schema 5 and Inbox durability

The fifth immutable migration adds a strict `inbox` table and a partial index for pending captures. Fresh files and upgraded files require reader and writer capability 5. The first four SQL steps and checksums remain unchanged. The controller offers a confirmed upgrade for a supported older file on a writable volume, with exclusive ownership and no duplicate identity. Opening alone never performs an upgrade.

## Capture identities

Each capture stores a canonical random UUID, a nonblank body of at most 65,536 UTF-8 bytes without NUL and a nonnegative millisecond timestamp within JavaScript's safe integer range. Optional origin and filing references each require both a kind and a UUID. The allowed kinds are meeting, task and resource. References intentionally outlive independently deleted targets. A pending capture has no filing reference. A filed capture retains its identity and original text.

The transaction journal includes the capture and the destination changes in the same group. Undo and point recovery use the recorded row versions. Recovery compares Inbox items when a historical workflow projection contains them. Legacy projections omit the section. Backup comparison fingerprints all seven columns. The offline import and reconciliation graph preserves captures independently of recycled or removed origin records.

SQLite keeps temporary triggers when a connection upgrades in place. The first write after upgrade checks for the Inbox trigger and installs the missing set before capturing any rows.

## Upgrade safety

Ordinary files use the existing verified sibling backup and staged migration. A protected version 4 file opens through the encrypted picker as a query-only SQLite image. On confirmation, the native owner publishes a byte-identical encrypted sibling without overwriting an existing path, verifies it with the unlocked identity and keeps it leased. Migration runs on a private in-memory copy. Before replacement, Daymark checks the schema, all records against the pre-upgrade inventory, the workspace projection and the encrypted round trip. It rechecks the safety copy and leased source generation. Only ciphertext is written to staging files.

After flushing the encrypted stage, the owner checks the safety copy's identity and bytes again just before the atomic replacement. A changed or missing copy stops publication. The atomic replacement commits the new generation. A failed final durability confirmation disables the owner until a fresh unlock. An ordinary backup path rejects encrypted owners. Recovery keys stay unchanged by upgrade. Keep protected safety copies and keys separate. See [Upgrade an older file](../user/upgrade-v5.md).

## Peer compatibility

New edits and outbound journal packets require schema 5. Upgrade each endpoint before resuming transfers. Version 5 can process authenticated protocol 1 packets that were already queued under schema 4. Legacy packets must use the earlier row vocabulary, including normalized plan sets. Inbox actions, Inbox rows, unnormalized plan rows, unknown tables and unsupported schema versions fail validation. Repository, history, shared prefix, change identities and attachment checks still apply.

## Reproduction

Run these checks from the repository root with only disposable synthetic fixtures.

```sh
cargo test --locked --manifest-path native-core/Cargo.toml --test schema_v5 --test storage --test recovery --test recovery_crash --test session
cargo test --locked --manifest-path native-core/Cargo.toml --lib -- session::protection::upgrade_tests session::migrate::rows storage::sealed
```

The checks cover the legacy upgrade chain, interrupted SQL steps, encrypted recovery-key unlock, cancellation, competing windows, rejection of a changed safety copy, encrypted Inbox filing and point recovery, migration with a missing target and legacy journal delivery. They use the native service with simulated dialog choices. Real Windows and macOS dialogs and filesystems still require [platform verification](https://github.com/julianhoelz94/daymark-desktop/issues/65).
