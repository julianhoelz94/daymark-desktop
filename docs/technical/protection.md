# Offline protection decision and recovery drill

**Status** · Cloud prototype for #40 and #51. Hold production use until cryptography, platform and recovery reviews. The [setup](../user/protection.md) and [unlock](../user/protection-recovery.md) guides use no service account.

## Product choices

| Boundary | Choice | Recovery |
| --- | --- | --- |
| C2 · Local repository | Keep readable creation. Offer protected creation explicitly, plus conversion to a new protected copy. Never replace a readable original during conversion. | An ordinary opening key or an independently saved recovery key opens the file. A passphrase can protect the ordinary key. |
| C3 · Remote backup | New destinations start protected even when the local owner is readable. Provision or load transfer keys first. The backup path fails closed on missing keys or failed verification. Protected repositories also produce encrypted manual snapshots. | Download the encrypted snapshot and choose **Open protected file** with the correct recovery key. Authentication to a provider grants no decryption capability. |
| C4 · End-to-end transfer | Encrypt records and attachments on authorized clients when end-to-end transfer is selected. Pairing and server authorization are separate from decryption. Keep shared secrets and key files outside provider settings. | Authorize a trusted peer and transfer the opening key by an independent secure channel. Revoke a lost peer at the service. Rotate keys, reprovision remaining peers and retain matching old keys offline for historical copies. |

## Boundary and exposure

| Observer | Visible | Limits |
| --- | --- | --- |
| Locked device or copied media | File names, locations, approximate size, times and age framing. Readable originals and readable exports remain exposed. | Anyone who also obtains a suitable key can decrypt. The recovery file itself is a bearer secret. Keep it physically independent. |
| OS and trusted native host | File selections, key files, native process memory, decrypted SQLite pages, attachment bytes, temporary input and rendered content. | The OS can retain recent paths, swap, crash dumps, clipboard data, search metadata and filesystem snapshots. Disk encryption, a protected user account and careful report handling are still needed. |
| WebView | Explicitly unlocked content, editor drafts and in-memory search, selected attachment bytes and safe status flags. | Never receives a key, passphrase, key path or raw parser diagnostic. An active compromised renderer could read displayed work or request privileged dialogs. |
| Backup provider | Account, network addresses, object IDs, timing, sizes, protected object bytes and applicable retention or version metadata. | A provider may deny service, delete or replay valid older data. Authentication and age stream validation do not independently establish freshness. |
| Sync server | Account, device authorizations, routing and synchronization metadata, sizes, timing and ciphertext when end-to-end protection is selected. | Revocation prevents future authorized traffic. It cannot revoke local knowledge, a copied identity or downloaded plaintext. |
| Support and CI | Only generated fixtures and safe operation names, counts or stable errors. | Never upload repositories, key files, profiles, crash reports, raw diagnostics or clipboard data. Use a fresh disposable directory. |

## Library and format

Use the Rust [age implementation](https://docs.rs/age/0.11.3/age/) pinned in Cargo. It provides portable standard age files, multi-recipient X25519 encryption, authenticated streaming and scrypt protection for a conventional identity file. This avoids application-defined cryptographic primitives and page encryption. The trade-off is a full memory image and a complete encrypted rewrite on each committed edit. SQLCipher could offer page-granular writes, but it would require reviewing a separate SQLite build, migration, key derivation and journal behavior on both platforms. Device-only keychains cannot meet the independent offline recovery requirement alone.

Each [identity file](../../native-core/src/storage/keys.rs) contains a freshly generated age secret identity and an age comment carrying the other **public** recipient. Keep both lines intact. Either file permits later saves to both recipients. The optional passphrase wraps only the ordinary identity with standard age scrypt at log N 17. On input the decoder caps log N at 18. Development profiles optimize the scrypt and Salsa20 crates so the test and interactive paths use the same work factor. The trusted chooser supplies a separate UTF-8 passphrase file. Treat it as sensitive and keep it separate. The independent recovery file never requires it. Key files are trusted input. An attacker who can edit a recipient comment can redirect later encryption to an unintended recipient. Use trusted, access-controlled storage for both files. No provider or profile stores a second copy of an identity.

The host waits for both explicit key destinations, refuses replacement, creates the selected files and synchronizes them. On Unix it requests owner-only mode 0600. On Windows new files inherit the destination’s permissions. Daymark cannot ensure privacy on shared folders or media without access controls. Choose trusted private locations. Before publishing data it reopens both and tests a generated encrypted sample. Cancellation between selections produces no keys. An interrupted write can leave incomplete new key files at the selected paths. Use fresh destinations and retain the prior generation. Rotation first verifies a new pair and a new encrypted image, then replaces the local ciphertext. It does not rewrap prior transfers, historical backups or already downloaded files. Device revocation is a separate operation.

## Changing active keys

For a readable owner, the device stores a repository-scoped SHA-256 digest of the two sorted public recipients when the user explicitly creates or loads transfer keys. The digest contains no private material. Either opening route produces the same digest. Devices may enroll a destination before their first key selection. After that choice an active destination cannot silently change to another pair, including across restart. The digest is local metadata, not a proof of account ownership. A trusted device profile is assumed.

Finish existing transfers and disconnect sync and remote backup destinations before replacing keys. Opening a local file or checking a recovery key never depends on the transfer catalog. After disconnection an old digest no longer blocks a new pair. Use a fresh destination after rotation. Existing hosted cursors, queues and remote history can still require the previous keys. Recovery of a stale configuration must not rely on reconnecting an obsolete service.

## Durable writes

1. [Native commands](../../native-core/src/session/protection/mod.rs) admit only operation names, chooser hints and revision checks. Window close or cancelled selection discards pending choices. Rotation checks the reviewed revision, exclusive window and absence of pending draft checkpoints.
2. The [owner](../../native-core/src/storage/sealed/mod.rs) holds an OS lease and decrypts one complete authenticated stream. SQLite runs in memory with defensive mode, untrusted schema, memory journal and temporary storage. It verifies schema history, relationships, IDs, integrity and resource hashes before the UI binds. No decrypted SQLite path, WAL, rollback file or plaintext attachment cache is created. The transient search index stays in memory. Protected draft checkpoints use the selected keys.
3. Before acknowledging a local edit, serialize only the committed main database, including receipts and embedded resources. Bound the raw image at 256 MiB. Encrypt to both recipients, decrypt again, compare exact bytes and validate a fresh in-memory database. Write only ciphertext to a sibling temporary file and verify its bytes before atomic publication. Hold the old and new leases across replacement. Check that the selected ciphertext still matches the previous generation before replacing it.
4. If publication fails before replacement, recover the previous database from cached ciphertext. If that rollback fails, deny further commands until reopen. After replacement the new keys and lease belong to the published generation. If storage cannot confirm that write, block further access until reopen and tell the user to keep both sets of keys. Incompatible legacy restore, scheduling and trial operations refuse protected owners. Explicit readable exports require a distinct warning and can remain readable indefinitely. No failed encryption silently changes the destination to plaintext.

## Reproducible checks and release work

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test protection` and `cargo test --locked --manifest-path native-core/Cargo.toml --lib storage::sealed`. The [disposable drill](../../native-core/tests/protection.rs) exercises credential cancellation, a corrupted stream, a wrong or missing identity, a forgotten passphrase, interrupted rotation, an old downloaded copy, stale operations, conversion and independent encrypted backup. The [publication test](../../native-core/src/storage/sealed/tests.rs) changes the ciphertext between commit and publication and checks rollback. Search generated files for the exact UTF-8 marker and the SQLite header. Do not retain any test identities.

Run `npx vitest run tests/protection.test.ts` and the [offline Chromium workflow](../../tests/workflow/protection.spec.ts) in `npm run test:workflow`. Transfer only the encrypted backup and recovery key to an empty synthetic profile. Confirm the ordinary key fails, recovery reveals the original generated meeting and the recovered copy accepts another edit.

The [credential adapter](../../native-core/src/session/vault.rs) tests missing entries, denied reads and failed removal with the keyring library’s mock store. It never uses an actual login or system keychain in the drill.

### Cloud drill record

| Exercise | Evidence from the disposable Linux environment |
| --- | --- |
| Native host | Five integration tests passed. A wrong passphrase failed, while the independent key restored the generated repository and its exact attachment bytes. Cancellation preserved the old ciphertext. Successful rotation excluded the old identity from the new generation while the older copy remained usable. |
| Publication and parsing | The focused rollback and malformed-input tests passed. A conflicting replacement refused the write, restored the prior main database and preserved the connection-local device state. |
| Recipient change | A connected-destination test rejected an unrelated pair before and after restart, accepted the matching recovery file and permitted a new pair after explicit disconnection. |
| Renderer | All eight focused tests passed with 100% measured statements, branches, functions and lines for the protection modules. |
| Offline browser and Rust host | A Chromium run created an encrypted repository, saved a meeting and made a protected backup. A second disposable profile received only that backup and the recovery key. Opening without the normal key revealed no meeting. Recovery restored the expected meeting and accepted a new edit. Searches of the generated files found neither the UTF-8 test marker nor a readable SQLite header. |

These results exercise generated keys, the test chooser and local files. They do not establish native OS dialog behavior, cross-platform recovery, live provider behavior or protection against a compromised machine.

| Release gate | Reviewer and remaining evidence |
| --- | --- |
| #40 · Cryptography | Independent security reviewer to assess identity-file trust, parser limits, memory retention, passphrase policy, recipient substitution, rollback and revocation. Age integrity alone cannot prove sender identity. |
| #51 · Local and transfer safety | Storage reviewer to exercise failed writes, disk exhaustion, interrupted replacement, duplicate paths, active queues during rotation and large workspaces. Review protected drafts and explicit readable export paths. |
| #65 · Native qualification | Windows and macOS maintainers to verify native dialogs, file ACLs, atomic replacement, suspend and crash behavior. Recover a generated protected backup offline in both transfer directions. |
| Remote and hosted rollout | Provider and synchronization reviewers to verify actual authorization, revocation, stale peer rejection, key rotation and retained copies. Simulated service evidence cannot qualify a live provider. |
