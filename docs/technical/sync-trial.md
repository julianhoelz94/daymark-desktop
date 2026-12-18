# Two offline peers and one shared history

**[Trial #20](https://github.com/julianhoelz94/daymark-desktop/issues/20).** Continue the hosted change-log experiment. Hold standalone WebDAV editing until server behavior, transfer costs and recovery are qualified. A destination that fails any conditional-write probe is **backup-only**, using new, independently verified versions at a separate location. Keep both options disabled in the offline pilot.

## Reproduce the comparison

Run `node --test scripts/sync-trial.test.mjs` with Node.js 24. Save the printed `DAYMARK_SEED` to replay the same generated input, reconnect order and acknowledgement delay. For example, use `DAYMARK_SEED=42 node --test scripts/sync-trial.test.mjs` in Bash. In PowerShell set `$env:DAYMARK_SEED = "42"` first. Cryptographic keys, nonces and record IDs are fresh each run.

The [tests](../../scripts/sync-trial.test.mjs) create a fictional meeting point and task occurrence. Two [clients](../../scripts/sync-trial/peer.mjs) keep separate local state files, device IDs, queues and receipts under an ignored temporary directory. They talk to a [disposable HTTP service](../../scripts/sync-trial/service.mjs) on loopback. The trial accepts no server address, account, personal repository or service credentials. Test cleanup closes each server and removes its generated files.

## Protocol under test

1. Pair the peers with a repository UUID, history UUID and SHA-256 digest of their shared initial state. The [file compatibility decision](portable-repository.md) keeps device authority and acknowledgements local. Reject a different lineage or verified prefix even if revision numbers agree.
2. While offline, save an encrypted change with one ID, target, original and proposed values, and the IDs of observed predecessors for that field. Project pending and confirmed changes together. The tests verify that editing sends zero bytes.
3. **Hosted** clients submit the next envelope with the confirmed revision and a digest of its prefix. A stale revision with matching ancestry requires a pull and retry. A matching replay gets its original position. Reusing an ID with different content fails. Pull only the suffix after the confirmed position and check its prefix digest. The in-memory server serializes accepted events. Use a transaction and a unique repository/change constraint in the next PostgreSQL trial.
4. **WebDAV** clients first exercise `If-None-Match: *`, duplicate create, a strong ETag, a valid `If-Match` replacement and a stale replacement. The stale attempt must return 412 and the surviving bytes and tag must match the second write. For each edit, conditionally replace a complete JSON snapshot of the encrypted history. A 412 triggers a fresh GET, verification of the full prior prefix, reconciliation and bounded retry. The trial shares its baseline in advance. A real destination would need a closed, verified snapshot including the baseline and attachments.
5. Advance the cursor and remove an acknowledged queue item together. The interruption trace discards the first successful response before local acknowledgement, reconstructs the peer from disk, reconnects the other peer first and replays the original mutation. Delayed duplicate acknowledgements cannot move the cursor twice. Changed identities, unexpected receipts and altered payloads leave pending work intact.

## Conflict matrix

Each assertion compares **both reopened clients** to a separately written expected view. The [merge logic](../../scripts/sync-trial/merge.mjs) retains the source envelopes, including superseded values. Concurrent writes remain active until a later change references them.

| Offline edits | Expected and observed result on both paths |
| --- | --- |
| Reply and move Friday 02.01.2032 to Monday 05.01.2032 | Keep the reply and Monday plan. Deadline remains 07.01.2032. |
| Two replies to the same point | Keep both unique changes. Display the trial strings in deterministic order. |
| Deadlines 08.01 and 09.01 | Show both alternatives after restart, preserve unrelated work and require an explicit choice. |
| Change “amber” to “green” and “glass” to “lamps” | Merge to “Check green lamps.” with both edits preserved. |
| Replace “amber” with “green” and “red” | Keep both complete drafts through restart. Reject an ordinary edit until the user resolves them. |

This conservative three-way paragraph experiment accepts two disjoint replacements separated by unchanged context. It compares Unicode code points and cannot infer arbitrary editing intent. Test longer multi-span edits, grapheme clusters, simultaneous insertions and rich text with an editor-aware merge implementation before adopting C1 in the product.

## Measured limits and costs

**Linux cloud simulation.** Node 24.22.3 on Debian 13, seed 42. The byte counter includes request and response bodies. It excludes headers, TLS, pairing, initial download and any provider overhead. One timed sample per path illustrates the measurement method. Loopback latency cannot qualify the product's network target.

| Path | Commit one planned-day change | First peer pull | Returning peer pull after five more replies |
| --- | --- | --- | --- |
| Hosted log | 606 bytes, 4.99 ms | 780 bytes | 2,628 bytes, 7.53 ms |
| Conditional snapshot | 704 bytes, 6.04 ms | 704 bytes | 3,059 bytes, 9.97 ms |

For one warm edit, assume one upload and one other-device download. Decimal MB estimates use twice the closed snapshot size for WebDAV and the observed 1,386-byte exchange for the hosted change, assuming no additional objects. These are size projections. No large files were transferred.

| Existing repository | Hosted one-field exchange | WebDAV one-field exchange |
| --- | --- | --- |
| 10 MB | 1,386 bytes | 20 MB |
| 100 MB | 1,386 bytes | 200 MB |
| 500 MB | 1,386 bytes | 1,000 MB |

A writer's additional verification GET adds one more snapshot. An unsuccessful conditional upload followed by a full refresh can add another two. The hosted trial still hashes and authenticates history locally. Measure large histories, compaction and checkpoint verification before making any scaling claim.

**Physical Windows and macOS peers.** No physical cross-device run, public WebDAV server, hosted deployment or production database was tested here. A CI rerun on another OS still simulates two peers within a process. Restart means reloading persisted state with the paired key available. Power loss, durable filesystem barriers and service restart remain separate tests.

## Encryption and next decisions

Each peer uses Node's built-in AES-256-GCM with a fresh random 96-bit nonce per change, a 128-bit tag and a shared random 256-bit in-memory key. The encrypted body contains field names, targets, text, dates and parent IDs. The authenticated clear header exposes repository and history IDs, baseline digest, device ID and change ID. A service also observes order, size, timing, revisions and access patterns. Wrong keys, changed headers and modified ciphertext fail authentication. This test has no production key store, device authentication or secure pairing. The disposable baseline is plaintext locally.

- **Hosted · go for the next experiment.** Repeat the acknowledgement-loss trace across a transactional server restart and device revocation. Test checkpoint rollback with independently stored client evidence.
- **WebDAV · hold.** Repeat conditional writes through a representative server and proxy. Verify large, encrypted closed snapshots, interrupted publication and recovery. Keep unsafe providers out of two-way editing.
- **Encryption and recovery · hold for separate qualification.** Pair a clean device using independently stored recovery material, then rotate keys and verify revoked devices cannot obtain future keys. Losing every key and recovery copy makes encrypted content inaccessible. The trial provides no recovery guarantee.
