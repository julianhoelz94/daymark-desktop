# Opening a local Daymark file

The [native owner](../../native-core/src/storage/mod.rs) keeps one SQLite connection and one operating system lock for each open physical repository. The host chooses the path using a native dialog. A renderer can request a command only for the file bound to its own window.

## Lifetime and isolation

1. **Create** requires an unused local `.daymark` path. Cancelling the native dialog skips storage. Exclusive creation refuses an existing file or link even when the user confirms an overwrite in the system dialog. The schema, independent repository and history UUIDs, revision zero and migration checksums commit together. The initial collection has no topics or sample items.
2. **Open** resolves aliases and requires an existing regular file. [Window bindings](../../native-core/src/session/mod.rs) route a known canonical path to its existing owner. The [file lock](../../native-core/src/storage/lock.rs) rejects other opens, including separate processes and hard links. Unix uses an advisory lock on the open file description. Windows reserves a byte at offset 2⁶⁰, beyond the SQLite address range, leaving ordinary data pages accessible. Both leases end when the operating system closes the handle after a crash.
3. **Run a command** on the host's serialized worker. Check the held physical identity against the path and recheck both UUIDs and capabilities before lending the connection to a trusted service. The physical comparison uses device and inode on Unix and volume and file index on Windows. The [meeting service](native-meetings.md) commits related writes together and returns success after commit.
4. **Close** releases the binding. The last window closes SQLite before releasing the file lease. The only routine companion file is SQLite's temporary `-journal` during a write. The default rollback journal mode is DELETE with full synchronous writes. Transfer a closed repository or a verified backup. A live file copied during a write can be missing committed work or need pages from its journal.

Use a local filesystem with reliable locking and flushes. Daymark checks for a single hard link at open and before each command. A second name could conceal an interrupted write because SQLite locates the journal by filename. External programs that ignore Daymark's lease, network mounts and external mirroring are outside this prototype's ownership guarantees. A new copy with either UUID matching an active owner is restricted to read-only access. The registry tracks open files in memory. It cannot recognize a previously closed copy by location after restarting.

## Inspection before writing

[Inspection](../../native-core/src/storage/inspect.rs) starts with a raw header check and a read-only connection. SQLite URI options, implicit creation and following the final symlink are disabled. The owner disables trusted schema, enables defensive mode, requires foreign keys and keeps transient query data in memory.

- Require SQLite rollback format and application ID `0x444d524b` (DMRK). Match the SQLite user version, the ordered migration checksums and the singleton repository row. Recreate the expected SQL definitions in memory and compare the entire object inventory, including indexes, views and triggers.
- Check integrity, foreign keys, UUIDv4 spelling, contiguous revisions, receipt identities, calendar days, occurrence ownership and the SHA-256 of every resource. A second check runs inside an immediate transaction to detect another SQLite writer and confirm the same logical identity. Roll back the probe without editing any rows.
- [Schema 1](../../native-core/src/storage/v1.sql) is the older fixture. [Schema 2](../../native-core/src/storage/v2.sql) adds reverse attachment lookup. An older supported file opens read-only. Only a separate verified backup and candidate operation may apply the upgrade. A newer file requires a known read projection and supported reader capabilities. An unsupported writer, an unknown writer feature, a read-only file or an unwritable parent folder limits the owner to reads.

## Handling failures

| Code | Safe action |
| --- | --- |
| `missing_file`, `invalid_path`, `empty_file`, `already_exists` | Locate the original or choose an unused name for a new repository. |
| `locked` | Close the other owner. Never break a lock. |
| `read_only`, `incompatible_reader`, `unsupported_format` | Check permissions and use a compatible reader or writer. |
| `identity_changed`, `storage_error` | Stop editing. Check the original location, media and permissions before reopening. |
| `interrupted` | Preserve the complete set of files and offer recovery to a new name. |
| `corrupt` | Preserve the source and inspect a verified backup. |

[Journal recovery](../../native-core/src/storage/journal.rs) requires confirmation and an unused destination. It locks the original, stages the data and rollback journal together in a fresh directory, compares SHA-256 digests, checks synced page records and lets SQLite roll back only the staged pair. It verifies the result, closes and reopens it read-only, then rechecks the originals before publishing the candidate without overwriting existing files. The recovered repository retains the original logical identities. Use only a matching original journal. SQLite checksums detect damage but cannot prove the provenance of a substituted file. Unknown journals, WAL sets, multiple hard links and inconsistent candidates require separate review or a prior verified backup.

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test storage --test session`. The [file tests](../../native-core/tests/storage.rs) generate temporary files, launch a separate test process and stop it before normal cleanup. They exercise acquisition by alias, refusal without changing file bytes, committed restart and a real interrupted rollback journal. The [session tests](../../native-core/tests/session.rs) cover window routing. Physical disconnects, power loss and Windows-to-Mac handoff need separate device evidence.
