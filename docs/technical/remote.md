# Native remote backup and WebDAV qualification

[Remote backups](../user/remote-backups.md) and [offline recovery](../user/remote-recovery.md) use the [remote session service](../../native-core/src/session/remote/mod.rs). Both providers start disconnected. The file menu performs no provider lookup on mount. Local status reads inspect the bound repository and its device catalog. Testing or connecting a destination grants access only to that provider. A separate command requests a backup or enables scheduled delivery.

## Ownership and failures

The [commands](../../native-core/src/session/remote/commands.rs) require schema 4, a writable binding, exact fields and the reviewed revision. Each delivery command must match the enrollment displayed in its own window. Disconnecting or switching accounts invalidates old controls even when the local revision stays the same. A native file dialog supplies any DAV application password and any download destination. The renderer never receives secrets. Each repository and provider has an independent device-local journal. It records the reviewed endpoint, account, schedule, queued version, local delivery receipts and discovered candidates. The vault key binds the credential to a specific enrollment, endpoint and account.

The registry captures committed SQLite bytes under the local owner. [Background workers](../../native-core/src/session/remote/jobs.rs) encrypt and verify the capture before authentication for delivery. Only encrypted pending files are staged. Missing keys stop the job. No network request or readable temporary backup is needed for encryption. An unrelated local save or backup can proceed during a provider request.

The native HTTPS client uses certificate and host verification, a bounded body reader, a 120-second request timeout and no redirects. Raw provider errors stay outside the WebView. Cancellation prevents the next request, including the next chunk. Bytes already accepted by a server can remain there. Stop an active job before disconnecting. Disconnect removes credentials and the local queue while leaving remote files untouched. An active WebDAV sync binding must first be disconnected separately.

## Delivery and retirement

[Scheduled delivery](../../native-core/src/session/remote/schedule.rs) binds approval to a digest of the canonical source path, repository identity, history and key recipients. Each new capture advances a revision and change ID checkpoint. The scheduler checks this ancestry before any provider request. A moved or restored copy, changed recipients, a branch missing the checkpoint, or a legacy schedule lacking consent details requires fresh approval. Reopening the approved copy with either matching key resumes its schedule.

The scheduler coalesces missed checks while open. Defaults are 24 hours and 14 daily, 8 weekly and 12 monthly points. [Rotation](../../native-core/src/session/remote/backup.rs) reuses the [local retention policy](../../native-core/src/session/schedule/retention.rs). A manual retry sends the existing queued ciphertext and retains its original ownership, ID, digest and capture time. New work remains available to a later capture.

Each upload has a UTC millisecond stamp, unique ID and SHA-256 digest in its name. These, file size, endpoint and account are visible metadata. Repository contents use the same protected file envelope as offline recovery. Success requires exact download equality. Only after saving a verified receipt can rotation remove older owned versions. The latest verified, manual and pinned versions are protected. A failed transfer pauses automatic retries for that destination, preserving the previous verified receipt.

A listing can be stale. Names from DAV or Drive have no deletion authority. Discovery alone cannot confirm a copy. Download checks the complete ciphertext digest and authenticates and inspects the decrypted SQLite image in memory. Publication preserves ciphertext and refuses replacement. Opening remains a separate offline action. No provider settings travel with the file.

## WebDAV checks

Use a complete, existing HTTPS collection URL. [WebDAV](../../native-core/src/session/remote/dav.rs) encodes non-ASCII and space characters and rejects credentials, queries, fragments and the reserved live filename in the endpoint. A temporary random object checks the following conditions.

| Observation                                                                                                                                     | Outcome                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Write or exact readback fails, or disposable object cannot be deleted                                                                           | No enrollment                                   |
| Immutable delivery works but validators are absent, weak, unchanged or stale writes succeed                                                     | Dated backups only, without unattended deletion |
| Conditional creation rejects a duplicate, a fresh update advances a strong tag, a stale update fails with 412 and the content remains unchanged | Eligible to pair separately for sync            |

The reserved live object is `daymark-live.snapshot`. Creation uses `If-None-Match: *`. Replacement and verified backup retirement use `If-Match` with the exact strong tag. [Sync coordination](../../native-core/src/session/connect/exchange.rs) checks the baseline and retries contention at most three times. A missing established object, corrupt content or changed history needs review. Preserve both devices and recover a verified copy before re-pairing.

## Drive scope and retry

A distribution needs a Google desktop client registration. Public build configuration uses `DAYMARK_DRIVE_CLIENT_ID` and `DAYMARK_DRIVE_CLIENT_SECRET`. A desktop application's embedded registration values cannot prove possession. The [authorization flow](../../native-core/src/session/remote/oauth.rs) uses a fresh S256 PKCE verifier, unpredictable state, the system browser and an ephemeral loopback redirect. It accepts a single scoped response and times out after three minutes. The only scope is `https://www.googleapis.com/auth/drive.file`. Denial, mismatch or abandonment leaves no active destination. The application never automatically relaunches authorization.

[Drive](../../native-core/src/session/remote/drive.rs) identifies the account by stable permission ID, displays the email and binds the selected unique application folder by ID. A refreshed credential must return the same account. The vault holds refresh tokens and resumable upload capabilities. Access tokens stay in process memory.

Drive allocates the remote file ID before upload. A restart checks the ID directly before consulting the server's committed range. A lost session starts a new session with the same ID. Uploads use 1 MiB chunks and verify ID, name, parent, trash status and exact content. Never rely on search results for acknowledgement. Review quota failures separately from expired credentials and account mismatch.

## Evidence and limits

[Native DAV tests](../../native-core/src/session/remote/dav_tests.rs) and [Drive simulations](../../native-core/src/session/remote/drive_tests.rs) use generated data only. They exercise key absence, interrupted acknowledgements, unsupported server behavior, rotation, offline recovery, browser callback validation, wrong accounts, lost sessions and quota. [Renderer checks](../../tests/workflow/remote.spec.ts) reject insecure enrollment without contacting a provider.

No live Google account, production DAV server or cross-platform device pair was used. A real Google sandbox, system browser, native key stores, platform dialogs and Windows-to-Mac handoff still require separate qualification. The transport-only size rehearsal does not raise repository encryption limits.

### Synthetic transfer measurements

Run `DAYMARK_DAV_MEASURE=1 cargo test --locked --manifest-path native-core/Cargo.toml --lib session::remote::http::loopback -- --nocapture` to repeat the size rehearsal. The [loopback test](../../native-core/src/session/remote/loopback.rs) uses a temporary local HTTP server. The regular suite uses 1 MB. It measures a conditional PUT, a complete GET with a strong tag and byte verification. The shared Linux cloud debug build recorded the following single samples while other builds ran.

| Generated payload | Bytes transferred, excluding headers |   Elapsed |
| ----------------- | -----------------------------------: | --------: |
| 10 MB             |                                20 MB |    334 ms |
| 100 MB            |                               200 MB |  4,126 ms |
| 500 MB            |                             1,000 MB | 13,347 ms |

These figures exclude encryption, TLS, internet latency and local reconciliation. They characterize the HTTP path only. Real provider performance, hardware limits and user-facing repository capacity require independent measurement.

The [loopback reader](../../native-core/src/session/callback.rs) keeps the listener cancellable. Each accepted browser socket explicitly returns to blocking mode, even when the OS inherits the listener flags. It allows up to two seconds and 8 KiB for complete headers. Only the request line reaches provider-specific state and code validation. Truncated and oversized requests never authorize a transfer.

The [two-profile drill](../../native-core/src/session/connect/tests.rs) forks a generated file, moves one planned occurrence and changes its deadline offline. It reverses the order of the uploads against a conditional store, forces a retry and reopens both files. The expected occurrence and deadline must survive together. An unsafe connection must leave the new local change queued and the remote version untouched.
