# Local backup scheduling

[Issue #27](https://github.com/julianhoelz94/daymark-desktop/issues/27) uses the [same SQLite snapshot and verification service](native-recovery.md) as the startup picker. The [user guide](../user/schedule-backups.md) covers setup, manual versions and failure recovery. This increment supports local folders and removable volumes. No cloud provider, account, network scheduler or background service is involved.

## State transitions

| Event | Stored state | Next action |
| --- | --- | --- |
| First writable open | Enroll a private local folder with a 24-hour interval and 14/8/12 retention. | Protect existing saved work. A never-edited empty file waits until its next due check. |
| Unchanged head | Keep the prior verified version. Advance the due instant. | Do not fabricate a restore point. |
| Changed head after one or more missed checks | Record the latest committed change ID, revision, capture time, version UUID and whole-file SHA-256. | Use one verified private snapshot for all eligible destinations. |
| Unplugged drive after an earlier success | Keep the previous verified version, pending ID and private bytes. Record the failure only for this target. | Check for the enrolled volume each minute and when reopened. Other targets continue. |
| Reconnect after several changes | Retry the same pending version under its original name. | If another interval elapsed, capture the latest change once. |
| Interrupted publication | Keep the pending record until independent verification succeeds. | Accept an identical stored file on retry. Never overwrite a collision. |
| Failed rotation | Keep the latest verified delivery and a rotation flag. | Retry retirement of only the remaining eligible files. |
| Remove destination | Save the smaller target list, including an explicitly empty list. | Stop retries, release unneeded private queue bytes and leave all delivered versions intact. |

## Storage and authority

The [native worker](../../src-tauri/src/controller.rs) sets a host-controlled folder under local app data. [Sessions](../../native-core/src/session/schedule.rs) check on successful open and on a 60-second worker tick while the repository is open. Windows sharing a physical owner share its schedule. Long disk operations can delay other serialized commands. Closing the app stops work until the next accessible open. Scheduling has no effect on unsubmitted drafts, previews, read-only owners or trial repositories.

The [catalog](../../native-core/src/session/schedule/catalog.rs) lives under a SHA-256 key derived from repository ID, history ID and canonical path. Moving or forking a file starts a separate local policy. No device authority travels in the portable file. A lock serializes updates. Each catalog replacement flushes a complete temporary file before same-directory publication. Missing or corrupt settings are distinct from an explicitly empty list. Corrupt settings fail closed.

The host accepts selected folders only through a native chooser. Other operations accept a scoped destination ID and, when needed, a version ID. Registration creates a random UUID marker in that folder. [The local adapter](../../native-core/src/session/schedule/archive.rs) checks the canonical folder and original marker before delivery or removal. It never recreates missing mount points. An unrelated drive mounted at the same path cannot satisfy the marker check by name alone.

An automatic job is identified by its enrolled destination UUID and durable version UUID. Capture once, persist pending references before delivery, flush a same-volume stage, compare its full digest and publish under an unused name. Reopen the target through the recovery verifier and compare its digest before and after inspection. Acknowledge the delivery before releasing the queue or rotating. A full drive or invalid candidate cannot authorize retirement. The private queue and delivered copies contain unencrypted work. Keep both in private storage.

## Time and retention

Intervals are elapsed UTC hours from 1 to 8,760. Saved versions retain a UTC timestamp and Gregorian month. A later offset or daylight-saving change affects only local display. Backward clock changes cannot retrigger a completed slot. Distinct changes with the same revision number after a restore have different change IDs.

[Rotation](../../native-core/src/session/schedule/retention.rs) walks verified automatic history in reverse commit order, resolving equal timestamps by insertion order. Each tier accepts the newest representative from its configured number of occupied UTC days, Monday-based weeks or months. Keep the union. An empty period consumes no capacity. Manual versions and pinned versions are protected independently. Counts accept 0 through 10,000. The latest verified version always survives.

Before retiring anything, verify retained history. Remove an obsolete version only when its generated path belongs to this enrollment and its stored SHA-256 still matches. Never enumerate a directory to discover deletion candidates. Manual file-dialog copies, pre-upgrade pins, pre-fixture protection, other devices and files from a previous enrollment are outside this catalog.

## Checks

~~~sh
cargo test --locked --manifest-path native-core/Cargo.toml --lib --test schedule
npx vitest run tests/schedule.test.ts
npm run test:workflow
~~~

[Session tests](../../native-core/tests/schedule.rs) use a synthetic device folder, clock advances, volume swaps and interrupted acknowledgements. Unit cases cover a 430-day calendar, gaps, tied instants, overlapping tiers and a changed file during verification. The [offline workflow](../../tests/workflow/schedule.spec.ts) changes only the disposable catalog deadline between application sessions, restores a missed backup into a clean profile and compares the committed revision and PNG hash. Set `DAYMARK_SCHEDULE_SEED` to the printed positive 32-bit seed to replay the same fixture. These checks do not certify physical removal, OS power-loss durability or native app launches.
