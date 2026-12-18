# Opening a local Daymark file

The [native owner](../../native-core/src/storage/mod.rs) keeps one SQLite connection and one operating system lock for each open physical repository. The host obtains the user’s file selection through a native dialog. A renderer can edit only the file bound to its own window. Within that file, [topic ownership](topics.md) determines where a meeting or task belongs.

## Lifetime and isolation

1. **Create** requires an unused local `.daymark` path. Cancelling the native dialog skips storage. Exclusive creation refuses an existing file or link even when the user confirms an overwrite in the system dialog. The schema, independent repository and history UUIDs, revision zero and migration checksums commit together. The initial collection has no topics or sample items.
2. **Open** resolves aliases and requires an existing regular file. [Window bindings](../../native-core/src/session/mod.rs) route a known canonical path to its existing owner. The [file lock](../../native-core/src/storage/lock.rs) rejects other opens, including separate processes and hard links. Linux uses flock. Windows and macOS reserve a byte at offset 2⁶⁰, beyond the SQLite address range. Darwin's whole-file locks would collide with SQLite's record locks. Its open-file-description leases exclude other owners whenever the handle is writable. Descriptors opened strictly read-only can share read leases and cannot gain write authority. All leases end when the operating system closes the handle after a crash.
3. **Run a command** on the host's serialized worker. Check the held physical identity against the path and recheck both UUIDs and capabilities before lending the connection to a trusted service. The physical comparison uses device and inode on Unix and volume and file index on Windows. The [meeting service](native-meetings.md) commits related writes together and returns success after commit.
4. **Close** releases the binding. The last window closes SQLite before releasing the file lease. On Unix, normal close explicitly releases the lease even if a concurrent process launch temporarily retains a duplicate descriptor. Darwin releases exactly the byte it acquired. A second owner still needs a successful nonblocking claim. The only routine companion file is SQLite's temporary `-journal` during a write. The default rollback journal mode is DELETE with full synchronous writes. [Transfer a closed repository](../user/move-a-repository.md) or a verified backup. A live file copied during a write can be missing committed work or need pages from its journal.

Use a local filesystem with reliable locking and flushes. Daymark checks for a single hard link at open and before each command. A second name could conceal an interrupted write because SQLite locates the journal by filename. External programs that ignore Daymark's lease, network mounts and external mirroring are outside this prototype's ownership guarantees. A new copy with either UUID matching an active owner is restricted to read-only access. The registry tracks open files in memory. It cannot recognize a previously closed copy by location after restarting.

## Shared windows and local state

The [controller](../../src-tauri/src/controller.rs) assigns the native window label. Opening a second window or detaching a tab shares the current file owner. Each window retains its own view and backup review. A detached tab can return only while its original parent remains bound to that file. [Tab transfers and checkpoints](tabs.md) preserve draft ownership through a failed window launch and release a closed window’s claims.

Windows poll the head revision of their own file. A competing write that arrives first invalidates an older expected revision. The editor keeps local changes for review and asks the user to resolve conflicting fields. After a lost acknowledgement, retry the same mutation ID and payload. The [command service](native-meetings.md) checks the receipt before the revision.

Draft checkpoints and [backup schedules](scheduled-backups.md) use the canonical path and both logical IDs to scope device-local state. Windows on one owner share a schedule. Moving the repository changes this scope. Checkpoints, destination preferences and pending deliveries stay outside the portable file. Protect this local storage because it can contain plaintext drafts and complete backup copies.

A [backup preview](../../native-core/src/session/restore.rs) blocks editor writes from its window. Replacing or upgrading the current file requires a single bound window, an eligible owner and native confirmation. The host reopens the file and checks both logical IDs before resuming the session. Opening a restored copy creates new logical IDs. A [trial copy](trial-copy.md) also has independent IDs and a portable batch marker. It receives no scheduled deliveries.

## Inspection before writing

[Inspection](../../native-core/src/storage/inspect.rs) starts with a raw header check and a read-only connection. SQLite URI options, implicit creation and following the final symlink are disabled. The owner disables trusted schema, enables defensive mode, requires foreign keys and keeps transient query data in memory.

- Require SQLite rollback format and application ID `0x444d524b` (DMRK). Match the SQLite user version, the ordered migration checksums and the singleton repository row. Recreate the expected SQL definitions in memory and compare the entire object inventory, including indexes, views and triggers.
- Check integrity, foreign keys, UUIDv4 spelling, contiguous revisions, receipt identities, calendar days, occurrence ownership and the SHA-256 of every resource. For a writable open, repeat inspection inside an immediate transaction to detect another SQLite writer and confirm the same logical identity. Roll back the probe without editing any rows.
- [Schema 1](../../native-core/src/storage/v1.sql) defines the original records and history. [Schema 2](../../native-core/src/storage/v2.sql) adds reverse attachment lookup. [Schema 3](../../native-core/src/storage/v3.sql) adds topic order, color and archive state, meeting dates and notes, decisions, point ordering, task priority, focus and deletion flags, and trial provenance. It requires writer version 3. [Schema 4](workflow-parity.md) requires reader and writer version 4 to keep recycled and skipped work out of all active projections.
- Schema 3 keeps its [snapshot projection](../../native-core/src/meetings/snapshot.sql). Earlier files use the [legacy read projection](../../native-core/src/meetings/legacy.sql). The [protected upgrade](native-recovery.md) applies missing steps to an isolated candidate after verifying a safety backup. A newer file requires a known read projection and supported reader capabilities. An unsupported writer, an unknown writer feature, a read-only file or an unwritable parent folder limits the owner to reads.

## Handling failures

| Code | Safe action |
| --- | --- |
| `missing_file`, `invalid_path`, `empty_file`, `already_exists` | Locate the original or choose an unused name for a new repository. |
| `locked` | Close the other owner. Never break a lock. |
| `repository_busy` | Check other windows for active drafts. Finish editing there before retrying an exclusive operation. |
| `stale_revision` | Refresh saved records, review conflicting fields and submit the resolved edit. |
| `read_only`, `incompatible_reader`, `unsupported_format` | Check permissions and use a compatible reader or writer. |
| `identity_changed`, `storage_error` | Stop editing. Check the original location, media and permissions before reopening. |
| `interrupted` | Preserve the complete set of files and offer recovery to a new name. |
| `corrupt` | Preserve the source and inspect a verified backup. |

[Journal recovery](../../native-core/src/storage/journal.rs) requires confirmation and an unused destination. It locks the original, stages the data and rollback journal together in a fresh directory, compares SHA-256 digests, checks synced page records and lets SQLite roll back only the staged pair. It verifies the result, closes and reopens it read-only, then rechecks the originals before publishing the candidate without overwriting existing files. The recovered repository retains the original logical identities. Use only a matching original journal. SQLite checksums detect damage but cannot prove the provenance of a substituted file. Unknown journals, WAL sets, multiple hard links and inconsistent candidates require separate review or a prior verified backup.

## Verification

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test storage --test session --test tabs`. The [file tests](../../native-core/tests/storage.rs) generate temporary files, launch a separate test process and stop it before normal cleanup. They exercise acquisition by alias, refusal without changing file bytes, committed restart and a real interrupted rollback journal. The [session tests](../../native-core/tests/session.rs) cover window routing. [Tab tests](../../native-core/tests/tabs.rs) check checkpoint isolation and transfer authority. Physical disconnects, power loss and Windows-to-Mac handoff need separate device evidence.
