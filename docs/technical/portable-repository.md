# ADR 001 · Opening and moving one Daymark repository

**Decision for the native prototype.** A cleanly closed `.daymark` file contains all local work. Opening it never grants permission to upgrade it or send anything. Each physical file has at most one owner across windows and processes.

**Go** for implementing the local owner and probe in [#15](https://github.com/julianhoelz94/daymark-desktop/issues/15). **Hold** a stable public format until snapshot, migration and restore drills pass in [#18](https://github.com/julianhoelz94/daymark-desktop/issues/18) and [#19](https://github.com/julianhoelz94/daymark-desktop/issues/19). This [#14 decision](https://github.com/julianhoelz94/daymark-desktop/issues/14) is a test design. The browser preview remains disposable.

## What travels

Use one local SQLite database. Include the [relational model and key constraints](portable-schema.md), embedded bytes, change history, unresolved edits and retry receipts. Rebuild derived caches from the file. A folder of loose resources would make a closed-file transfer incomplete. A live shared database on a mounted drive would bypass the local owner.

| Identity | Stored in the file | Meaning |
| --- | --- | --- |
| Repository UUID | Yes | Logical workspace, independent of filename and path. |
| Record UUID | Yes | Stable target within a repository, including meeting, point, reply, task and occurrence. Titles may repeat. |
| History UUID | Yes | Lineage assigned at creation even when offline. For reconnection also require a verified common ancestor. A matching local revision number alone proves nothing about ancestry. |
| Device ID | No | Local installation identity. Changing computers never transfers authority. |
| Physical file ID | No | Host-resolved identity of an open handle on its volume. Aliases must resolve to one owner. Revalidate after a replace or move. |

Keep endpoint URLs, credentials, device authorizations, machine paths, active delivery queues, acknowledgements, backup schedules, reminder jobs and window state on the device. Preserve the underlying changes in the file so a missing local queue loses no edits. A new computer can read the entire repository offline.

## Decide before opening for writes

Resolve the path without creating anything. Check for an existing owner under a host lock. Inspect an unowned file without allowing a writer, automatic recovery or a sidecar to appear. Resolve aliases by file identity. Recheck the opened handle and both logical IDs before granting a writer. If identity cannot be established, stop. The renderer cannot select an owner by supplying an ID.

Check the format marker, schema version, minimum reader and writer versions and required features. Compare integer capabilities with the app's supported set. Use a known read projection for every readable version. An unknown required reader feature or a missing projection makes the file unsupported even if the numeric version looks familiar. Reject invalid headers, inconsistent metadata, integrity failures and broken links. Recheck hashes before trusting embedded content. A locked encrypted file needs a separate unlock step.

Use the **first applicable row**. Every row starts offline with **no migration and no network delivery**. The artifact column covers new repository files or sidecars from this attempt. Explicit recovery and backup are separate operations.

| Probe | Mode | Write | Artifact | Next step |
| --- | --- | --- | --- | --- |
| Missing recent file | Refuse | No | None | Locate the original. Never create a replacement. |
| Empty file, including zero bytes | Refuse | No | None | Create at a new unused path. A valid repository with zero tasks is supported. |
| Locked by an unrelated process or awaiting unlock | Refuse | No | None | Retry after release or unlock. Never break locks. |
| Interrupted write or unexplained journal | Recover | No | None | Preserve the complete set and recover a copy. |
| Corrupt or inconsistent data | Recover | No | None | Isolate the source. Inspect a verified backup. |
| Unsupported format or no compatible reader | Refuse | No | None | Show the required compatible reader when known. |
| Readable restore request | Preview | No | None | Compare in isolation, even for the current file. |
| Physical file matches an owner but either logical ID changed | Refuse | No | None | Recheck replacement and identity. |
| Same physical file and IDs, second window | Route | No new writer | None | Use the existing owner and its permissions, including read-only. Refuse if routing fails. |
| Different file with the same repository or history ID as a known file | Preview | No | None | Review as a potential copy. |
| Older readable schema with a known upgrade path | Read | No | None | Offer a verified upgrade separately. |
| Newer readable schema or missing writer capability | Read | No | None | Use a compatible writer. Never downgrade. |
| Supported file or folder without write access | Read | No | None | Save a verified copy to a writable destination. |
| Supported writable file, independent owner | Edit | Yes | Temporary transaction journal during writes | Serialize commands for this repository. |

For a managed open handle, consult its owner for committed state. Its active transaction journal is expected. Treat unexpected changes under the owner as an identity failure. Preview of a live repository uses a consistent read from the owner. Never attach a second writer to inspect it. Track prior locations locally for duplicate detection. A previously unseen computer cannot distinguish a byte copy from a move by UUID alone. In that case local editing can proceed, with transfers still disabled.

## Portable at rest

1. **While editing**, the owner serializes writes. Start the pilot with SQLite [DELETE journal mode](https://www.sqlite.org/pragma.html#pragma_journal_mode) on local storage. This fits one owner and a portable closed file. Measure contention before considering WAL. Neither the file nor its [temporary journals](https://www.sqlite.org/tempfiles.html) belong in an externally synced directory.
2. **For a backup while open**, pause incoming changes and writes at a committed revision. Use the [SQLite online backup API](https://www.sqlite.org/backup.html) to a unique staging file outside the active path. Finish and close the destination, then reopen it independently. Check repository and history IDs, version and revision, integrity, [foreign keys](https://www.sqlite.org/pragma.html#pragma_foreign_key_check), record counts and SHA-256 of every embedded resource. Record the closed artifact's checksum and publish only a verified version. Interrupted or full-disk attempts never count toward retention. Preserve prior verified snapshots.
3. **On last close**, stop incoming writes, settle acknowledged work, close every statement and database handle and release ownership. Confirm a clean state before offering transfer. Move only the closed file or a verified snapshot. Check its digest at the destination before retiring the source. Never move a live database or [separate a journal from its database](https://www.sqlite.org/howtocorrupt.html).
4. **After interruption**, establish exclusive ownership and preserve the original file and its matching sidecars together. Recover on an isolated copy using a compatible engine. Verify the last complete revision and referenced content. Offer a verified recovery candidate alongside the original. If the set is incomplete, ambiguous or locked, stop and offer a prior verified version. Never clear a journal to force the file open.

## Upgrade and rollback

1. Confirm user intent, available space, exclusive ownership, the complete sequence of immutable numbered migrations and recorded checksums. Stop on a gap, divergent checksum or unknown schema. Pause all writers and transfers.
2. Pin a fresh verified pre-upgrade snapshot at the current revision. Failure leaves the original unchanged. Create a separate working candidate. Keep the protected snapshot out of rotation.
3. Apply each pending version exactly once in order on the candidate. Commit its data changes, schema history row and new compatibility metadata in one transaction. Reopen, verify all invariants and compare expected content after the full chain. A partially migrated candidate is never selectable.
4. Only after verification, close handles and publish with an atomic replacement on the same volume. Keep the protected snapshot and a durable device-local recovery record of the expected old and new digests. If atomic replacement is unavailable, stop and offer the verified candidate at another path.
5. On restart after a failure, check which complete version is present. If the original is intact, reopen it with a compatible reader. If the new file is fully verified, finish registration. Otherwise keep both, open the pinned backup in preview and show the recovery options. Preserve any later edits in a separate verified copy before user-confirmed rollback. Reconcile before reconnecting. Never run reverse migrations against the only copy.

## What happens to unsent work?

| User intent | Identity and work | Allowed effects |
| --- | --- | --- |
| Preview a restore | Preserve both IDs. Show backup time, revision, counts, verification results and differences, including unsent changes. | Isolated read only. No reminders, delivery or source changes. Cancel leaves both files intact. |
| Save an independent copy | Allocate new repository and history IDs. Retain record IDs, rebind internal references and preserve unresolved work as reviewable content. Create a new baseline. | Save to a new path only. No inherited queues, receipts eligible for replay, pairing, credentials or destinations. |
| Replace after review | Show differences and take a fresh verified backup of the current file first. Preserve divergent work. Require confirmation and use the protected replacement procedure above. | Stay disconnected until reconciliation. A failed backup or verification stops replacement. |
| Continue a moved file | Confirm the old owner closed and verify the transferred digest. Keep repository, history, record and change IDs. | Local edits only. Transfer no device authority. Review a stale or divergent copy before reuse. |
| Reconnect later | Verify both logical IDs, local authorization and a common base. Compare local, unsent and remote changes. Preserve both sides of unresolved conflicts. | Build a new device queue from reviewed changes. Never publish an inherited queue or overwrite a newer history. If the base is absent, remain offline. |

## Account-free use and open encryption questions

Local creation, editing, local backup and recovery require no account or network. The agreed choices are optional encryption at creation, encryption by default for newly configured remote backups and a recovery key stored separately. Remote destinations start disabled.

[Issue #40](https://github.com/julianhoelz94/daymark-desktop/issues/40) must determine which implementation protects temporary files and indexes, how readers identify and unlock an encrypted format offline, what metadata remains visible, and how rotation, wrong keys and lost devices affect recovery. Unlock failure must never initialize an empty repository.

## Verification and limits

Run `npx vitest run tests/portable-opening.test.ts tests/portable-handoff.test.ts`. The [opening cases](../../tests/portable-opening.test.ts) exercise a [test model](../../tests/support/open-policy.ts) using synthetic probe results. They cover aliases, competing identities, versions and restore precedence. Compare the same decisions with real host probes in #15.

The [handoff design](../../tests/support/portable-handoff.ts) currently runs with [in-memory drivers](../../tests/portable-handoff.test.ts). For native evidence, bind isolated Windows and macOS drivers to the same assertions, disable networking, log attempts and transfer only the cleanly closed artifact. Create on Windows, compare the logical records and digests on macOS, move one planned day offline and reopen on Windows. The deadline, reply, unsent change, resource bytes and identities must survive. With an incompatible reader, require refusal, unchanged bytes and zero attempted side effects.

These tests cannot demonstrate OS locking, durable flushes, actual migration recovery or cross-platform SQLite behavior. Run native handoff and interruption drills before accepting any real repository.
