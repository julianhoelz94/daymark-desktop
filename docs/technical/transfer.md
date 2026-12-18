# Transfer and recovery boundaries

Daymark opens a local file without contacting a server. Connections are per repository and device. An ordinary local file and its local snapshots are readable. The [protected format](protection.md) seals local data separately from the transfer keys used to send snapshots from a readable file. Keep testing with synthetic work until independent security review and native recovery drills are complete.

## Choose a path

| Intent | Consent and verification | Failure behavior |
| --- | --- | --- |
| Keep dated copies | [Remote backups](remote.md) require a tested WebDAV folder or a scoped Drive authorization. Scheduling has its own opt-in. | A failed upload cannot retire the last verified version. |
| Exchange a file | [WebDAV sync](../user/connect.md) requires proof of conditional creation, strong validators and stale-write rejection. Local confirmation binds keys, enrollment, destination and history. | A changed enrollment invalidates the consent review. Missing content, changed history and exhausted retries stop the exchange. |
| Exchange changes | [Hosted sync](hosted.md) uses an optional service, individual device credentials and explicit approval. | The client retains local work through sign-out and outages. Revocation prevents future access but cannot retract an earlier download. |
| Recover or diagnose | [Health checks](health.md) and [repository recovery](native-recovery.md) compare independent evidence before publication. | Keep an untouched source and a verified recovery path. |
| Migrate legacy work | [Inventory and cutover](migrate.md) inspect only the documented layouts and require separate approval of the preview. | Unrecognized data needs review. Rehearse on generated sources. |

## Confirm delivery

The [native coordinator](../../native-core/src/session/connect/mod.rs) uses one live method at a time. Switching methods takes a safety copy. A window polls a job ID. A response for an old connection cannot acknowledge newer work. The [exchange](../../native-core/src/session/connect/exchange.rs) verifies content before applying [reconciliation](reconcile.md). A successful remote backup does not imply sync. A successful local transaction does not imply receipt by a provider.

## Test boundaries

Use the repository checks in [native quality](native-quality.md). The [service checks](hosted.md) require an isolated PostgreSQL instance. The local Drive rehearsal simulates browser consent, refresh, chunked transfers and verified downloads. No live account has been authorized. WebDAV transfer timings in [the qualification report](remote.md) cover a disposable transport. Windows and macOS pairing, real providers, keychain prompts, live cutover and recovery under deployment conditions remain unverified. No service is provisioned by installing the desktop application.

## Rehearsal checklist

The [Linux check](../../.github/workflows/check.yml) runs the desktop checks, starts disposable PostgreSQL and exercises two native sessions against a simulated identity provider. No live provider credentials belong in CI. To repeat the pairing step, follow [the service instructions](../../server/README.md#isolated-verification).

| Issues | Exercise with generated data | Still needed before relying on it |
| --- | --- | --- |
| #40 and #51 | [Offline recovery](../../tests/workflow/protection.spec.ts) with separate keys, key rotation, tampering and interrupted writes. | Independent cryptographic review, platform storage review and a transfer between disconnected machines. |
| #41 and #42 | [Backup controls](../../tests/workflow/remote.spec.ts), credential errors, simulated Drive consent, interrupted uploads and independent downloads. | Opt-in provider accounts, native browser consent and platform key store prompts. |
| #43 and #46 | [Independent edits](../../native-core/tests/reconcile.rs), conflict review, repeated deliveries and recovery of pending proposals. | A prolonged multi-device trial including reconnect, disconnect and provider changes. |
| #44 and #45 | [Two hosted profiles](../../server/tests/peers.ts) and [WebDAV exchange](../../native-core/src/session/connect/tests.rs) including rejected stale replacements. | A private HTTPS deployment, production server behavior and a Windows to Mac exchange in each order. |
| #47 and #50 | [Inspect, stage and recover](../../native-core/tests/health.rs) across a missing journal entry or a generated batch. | Rehearse a device interruption on the target filesystems. |
| #48 and #49 | [Inventory and cutover](../../native-core/tests/migrate.rs) with generated Markdown and SQLite input. | Review source compatibility before using a new legacy layout. |

The [layout check](../../tests/workflow/layout.spec.ts) exercises Week with the same tasks at 1366 and 900 pixels and checks the page at double text size. It also measures the four-pixel white gaps between tasks and adjacent days. To capture the synthetic screens locally, set `DAYMARK_CAPTURE_PILOT=1` for `npm run test:workflow`. The output stays in the ignored workflow results directory.
