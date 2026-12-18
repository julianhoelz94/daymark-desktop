# Native backup and offline recovery

The [recovery service](../../native-core/src/recovery/mod.rs) implements local backup, comparison, independent copy and protected publication for [#18](https://github.com/julianhoelz94/daymark-desktop/issues/18) and [#19](https://github.com/julianhoelz94/daymark-desktop/issues/19). Start with [Restore a backup offline](../user/restore-offline.md) for user steps. [Scheduled backups](scheduled-backups.md) reuse this verifier for automatic local versions. The [portable repository decision](portable-repository.md) describes the ownership model and longer-term compatibility rules.

## What counts as a backup?

1. The native host serializes commands for the owner. A deferred read transaction pins one committed view while the service verifies the source and computes its inventory. SQLite's online backup API copies this view to a new file beside the requested destination. A busy or incomplete copy fails.
2. Close the SQLite destination. Stream it into a second private stage, flush it and release the first stage. A `.daymark-backup` file contains the 16 ASCII bytes `DAYMARK/BACKUP1\n` ending in a line feed, eight big-endian bytes of UTC Unix milliseconds, a 32-byte SHA-256 digest and the complete SQLite file. The digest covers the magic, time and closed payload in that order. This detects accidental damage. It offers neither encryption nor authentication.
3. Reopen this envelope, check the header and checksum and extract it to a new same-volume file. Validate the rollback journal format and open a separate read-only handle with trusted schema disabled. Verify the application ID, known schema projection, ordered migration checksums, reader capabilities, SQLite integrity, foreign keys, revision chain and every embedded resource's length and SHA-256. Compare both logical IDs, version, revision and complete record inventories with the committed source. Each inventory contains per-key typed row hashes, including changes and retry receipts.
4. Flush and publish under a new name only after all checks pass. Never replace a prior snapshot. Full writes and flushes on the destination volume test the actual space available. Allow room for multiple complete images and a temporary rollback journal. On failure, select an unused location and try again. Orphaned `.daymark-stage-*.part` files are ineligible for opening or restoration.

## Preview and independent copies

The picker accepts a verified envelope or a closed local repository. A plain source must pass the physical lease, file identity, header and sidecar checks before copying. The host retains its SHA-256 or the envelope checksum, rechecking it before reading records or installing anything. Preview can issue only the read projection on a temporary database. The host blocks live edits, backups and upgrades from that window until cancellation or a successful restore. Other windows may keep editing. The replacement prompt shows the target revision used for the comparison, and subsequent changes invalidate confirmation. No account, reminder or provider services are started.

An independent copy changes the repository and history UUIDs in one transaction. Cascading history references preserve unsent edits, local record IDs and links. The retained revision chain forms the new baseline. Prior mutation receipts are removed. The local profile ID, authorizations, credentials, endpoints and background jobs stay outside the file. Daily reminder preferences and date claims retain the original installation IDs. A different installation must opt in separately. Unknown tables and triggers fail verification. A separate read verifies the expected new IDs and remaining records before publication to an unused, sidecar-free path. Reopening checks the new owner from scratch.

## Upgrade and explicit replacement

Schemas 1, 2 and 3 support read-only opening and a protected upgrade to schema 4. Schema 2 adds the reverse attachment index. Schema 3 adds topic presentation, agenda and task fields, and a trial batch table. Schema 4 adds the [workflow tables](workflow-parity.md). Each new table contributes an empty collection to the pre-upgrade inventory. For a legacy file the comparison projects the exact new defaults and row-based positions, treating the missing trial table as empty. Verification hashes all actual values after migration. A compatible future reader projection may be inspected, but changed writer requirements block mutations. A legacy independent copy still requires a separate upgrade.

The host requires a single bound window for either operation. Replacement additionally requires a writable owner and matching repository and history IDs. The comparison stages the selected file on the target volume. It reports added, removed and changed keys per table, including local changes. A digest over the current IDs, schema, revision and ordered record hashes binds confirmation to that review. The host revalidates both revisions before proceeding. Restoration never merges or reconciles histories.

1. Save a new verified `Daymark-safety-<uuid>.daymark-backup` beside the current file. Close SQLite while retaining the owner's exclusive OS lease. Reject hard-linked targets. Reopen the published pin, compare with the current inventory and recheck the closed original. Keep this pin indefinitely. No rotation or retention cleanup runs.
2. For upgrades only, use the extracted pin as the working copy. Apply each missing immutable step exactly once, recording its checksum, SQLite user version and repository version in the same transaction. An interrupted or divergent step cannot change the original. For replacement, use the verified incoming revision.
3. Reopen and verify the final candidate against the expected records. Persist a sibling `.daymark-backup.recovery.json` with SHA-256 values for the complete original, final candidate and protected envelope. Recheck all three digests and the held file identity. Atomically rename the candidate over the current path on the same volume. Flush the parent directory on Unix. Filesystems without a successful atomic replacement leave the protected version available.
4. The host reacquires ownership and validates the visible file even after failure. After interruption, reopen normally to validate the complete old or new version. For manual diagnosis compare its SHA-256 with `before` and `after` in the record. A different digest can mean subsequent edits. Preserve that file and matching sidecars, preview the safety backup and save a separate verified copy. No automatic rollback or reverse migration runs.

## Verification

Run the following from the project root using the [native toolchain](native-quality.md).

~~~sh
cargo test --locked --manifest-path native-core/Cargo.toml --test recovery --test recovery_faults --test recovery_crash
~~~

[Round trips](../../native-core/tests/recovery.rs) cover same-title tasks, reply links, planned days, deadlines, resource bytes, changed identities, protected rollback and repeated upgrade. [Failure cases](../../native-core/tests/recovery_faults.rs) cover a concurrent uncommitted edit, truncation, tampering, foreign keys, swapped files and publication failures. [Child processes](../../native-core/tests/recovery_crash.rs) terminate after each migration write and commit using SQLite's test-only trace callback. A Unix subprocess also limits writes to simulate exhaustion without filling the volume.

These checks do not demonstrate power-loss durability, a real Windows-to-macOS transfer or zero network requests from a packaged desktop app. Repeat the [native handoff drill](portable-repository.md#verification-and-limits) offline on both supported platforms before accepting real data.
