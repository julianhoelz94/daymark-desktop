# Personal hosted sync

This optional, single-owner service is a prototype. Offline use never requires it. Devices keep their own databases. See [pairing](../user/hosted.md) and [the transfer protocol](../../server/README.md).

## Pairing and authorization matrix

The service is provisioned for one exact OpenID Connect issuer, audience, public client and subject. Every private call requires a signed, unexpired access token for that owner and scope. The native client signs in through the system browser using authorization code with S256 PKCE and a random loopback callback. A separate random credential binds one installation to one repository and service. Only its digest is held on the server.

| Caller                                                                    | Pair                                                                | Read, upload, publish                | Review or change devices                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------ |
| First authenticated installation                                          | Creates one history and its first active device after local consent | After successful pair                | May authorize another device               |
| New installation with same identity and repository                        | Requests approval under its own ID                                  | Denied pending approval              | Cannot approve itself                      |
| Registered active installation                                            | Can repeat with matching credential and history                     | Allowed at the matching server epoch | Can approve or revoke another installation |
| Revoked device, substituted credential or different account               | Denied                                                              | Denied                               | Denied                                     |
| Wrong audience, expired session, different history or stale service epoch | Denied                                                              | Denied                               | Denied                                     |

Review the exact device and repository IDs before granting access. A user must transfer an initial verified copy and matching key material independently. Neither identity provider access nor device approval supplies decryption keys.

## Independent recovery drill

1. Stop ingress and take a PostgreSQL backup to protected off-server storage. Keep an independent verified local repository backup and recovery key separate.
2. Restore PostgreSQL into an isolated private network. Keep the application endpoint disabled. Compare row counts, verify the stored chunk hashes and check all published references.
3. Rotate the service epoch for each restored repository before accepting traffic. Review device approvals against records outside the failed instance. Revoke obsolete and missing devices before exposing the recovered endpoint.
4. Retry a queued edit from a client pinned to the previous epoch. Require rejection before any chunk or change is accepted. Keep local work intact. Compare a verified local copy with the restored history before setting up a replacement destination.
5. Check the original file offline after disconnecting. A server database dump is never a portable Daymark repository.

## Local delivery and recovery

The [native provider](../../native-core/src/session/hosted/mod.rs) keeps browser authorization, PKCE, proof and bearer credentials outside the webview. Only the random device proof goes into Windows Credential Manager or macOS Keychain. A missing item allows initial provisioning. A locked store or other read error preserves both the original binding and any active session. Short-lived bearer tokens stay in native memory and require fresh sign-in after the app exits. Automated fixtures keep all credentials in memory. A background worker fetches and verifies encrypted fragments. Only the checked owner can commit changes. A per-installation encrypted file retains the accepted epoch, cursor, delivered IDs and the mapping from resource addresses to ciphertext fragments. Sign-out removes the session credential and keeps the separate installation proof for renewed sign-in.

The client reads older deliveries before uploading new work. It verifies fragment digests, decrypts with the locally supplied keys, checks the complete manifest against its envelope and checks the original attachment hashes. The shared reconciliation layer applies each action and records conflicts. Before publishing a newer cursor, the device catalog saves the extra delivered action IDs until the next complete acknowledgement. Interruption before replacement replays an idempotent delivery. Offline status checks both these IDs and the previously confirmed set against the local journal, including unresolved conflict receipts. The worker also compares the encrypted cursor’s own delivery set with that journal before polling. Restoring an older local file with missing actions blocks sync until recovery. Upload confirmation waits for the server copy to return through the same checks. A lost response leaves the journal available for retry. A restored or missing service cannot silently reset a pinned epoch.

The relay learns repository, history, device and change IDs, approver activity, timestamps, order, sizes and ciphertext addresses. Resource names, plaintext addresses and content stay inside the encrypted payload. Revocation stops future authorized traffic. It cannot erase prior copies or rotate encryption keys. Rebuild trust from a separate verified copy and rotate keys after device loss. Start a fresh destination for the new keys. Neither the old checkpoints nor historical ciphertext are re-encrypted automatically. Protect the server and identity provider against compromise. A malicious service can still withhold traffic or replay previous state.

The desktop polls every 1.2 seconds while idle after explicit pairing. It defers while editing or hidden and backs off on outages. Each check processes at most 64 deliveries before yielding. This keeps work local when offline and bounds renderer activity. See [the private service guide](../../server/README.md) for wire limits and deployment precautions.

## Disposable evidence and limits

The focused Node 24 test uses signed short-lived credentials and a disposable PostgreSQL 17 cluster. It exercises private listener startup and shutdown, invalid credentials, expired grants, simultaneous publications, duplicate IDs, missing resources, revocation and an independent physical database clone with its epoch changed. The native peer test runs two Rust sessions against the same protocol with independent device IDs and files. It checks attachment reuse, edits on both devices, reopening, sign-out with queued work and refusal after revocation. An outage fixture verifies retained local work and unchanged cursor through errors and restart. A rollback drill interrupts after a successful download, reinstalls an older file at the same path and checks both offline status and the independent worker guard.

With concurrent builds on the shared Linux host, two runs of 30 small edits each measured warm loopback API p95 at 2.207 and 1.836 seconds. Each sample included a 1,400-byte encrypted payload upload, publication, pull and recipient download. Initial catch-up of 32 deliveries took 6.865 and 9.276 seconds. Separate 512 KiB fragment transfers with a manifest took 2.328 and 0.488 seconds, respectively. These synthetic timings exclude the idle wait, local encryption, reconciliation, rendering and external TLS. Keep catch-up and large attachments in the background. The under-three-second goal was met for the measured warm API path. Treat end-to-end performance as unverified until repeated on paired native profiles with a representative secure link. The Windows and macOS pairing drill, an external provider and a deployed HTTPS ingress remain untested.

### Warm edits across native profiles

Run `DAYMARK_HOSTED_MEASURE=1 RUST_TEST_NOCAPTURE=1 npm --prefix server run peers` after installing the locked server dependencies. The [native rehearsal](../../native-core/src/session/hosted/tests.rs) creates 20 unique topics after the initial exchange. For each edit it starts the clock before the first local write, synchronizes the sender and recipient, then verifies the title and total count in the second file. It reports the nineteenth fastest result. The ordinary test makes one additional edit and checks that revoking the recipient blocks the following change.

On the shared Linux host during concurrent builds, the 20-edit p95 was 2,741 ms. This includes local persistence, encryption, PostgreSQL, server acknowledgement and reconciliation. The harness explicitly requests both exchanges. It omits idle polling, external TLS, OS credential prompts and display time. Keep automated catch-up off the typing path. The three-second user-visible target remains open until both native windows are measured on a representative link.
