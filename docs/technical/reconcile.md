# Offline reconciliation and delivery state

## Protocol 1

The transport authenticates and decrypts native bytes before passing them to the shared reconciliation service. Neither host commands nor the webview accept a path, arbitrary peer rows or a replacement document for a conflict. The service requires schema 4, protocol 1, the selected repository UUID, history UUID and matching pre-journal history. Reject other protocols until a separately reviewed decoder exists. A changed identity needs an explicit recovery review.

Each user transaction assigns its immutable change UUID, base revision, affected ID, installation ID and ordered before and after rows. Its default delivery state is pending, defined by absence from the device's exact acknowledgement set. The same journal works while disconnected. A transfer carries an ordered manifest of IDs plus the original actions and the attachment bodies addressed by SHA-256. A transport may omit already known actions. Missing dependencies, changed repeats and damaged bytes reject the transaction. Replays use the stored source proposal, never a reconstructed merge from the receiver's current state.

The receiver checks tables, keys, row shapes, attachment hashes, physical integrity and workspace projection. An accepted or deferred change gets a revision and a namespaced receipt in the same writer transaction as any live edits. A crash before commit applies nothing. A crash after commit can cause another delivery but cannot repeat an action. A provider acknowledges only the exact manifest it independently confirmed. The local profile stores a digest of the destination and file path, the history, method, confirmed IDs, time and a redacted diagnostic.

When a device forwards both sides of a conflict, the optional `held` map records which earlier changes competed with each proposal. This evidence stays outside the immutable origin rows. A receiver validates each reference against the complete ordered manifest and checks the actual edits locally. The map includes resolved conflicts so a later device can replay the decision against the same alternatives. The [relay tests](../../native-core/tests/reconcile_relay.rs) cover a fresh reply against deletion or carryover, repeated delivery and a late first download.

## Merge decisions

| Concurrent work                                            | Result                                                                                                                                                                                                                |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New replies under one question                             | Keep both in stable origin revision and UUID order.                                                                                                                                                                   |
| Separate rows or fields, such as a reply and an assignment | Apply independently. Unrelated actions can pass a deferred group.                                                                                                                                                     |
| Same prose field                                           | Merge single nonoverlapping line ranges. Retain the full alternatives for overlapping or ambiguous spans. The reviewer can join competing drafts.                                                                     |
| Same deadline or daily total                               | Compare the exact alternatives. Never sum totals.                                                                                                                                                                     |
| Plans                                                      | Group assignments by occurrence. Preserve independent additions and moves. Compare different moves of a shared original day. Identical occurrence and date pairs collapse. Distinct occurrences on that date survive. |
| Duplicate completion                                       | Generate the same opaque successor UUID from a domain-separated digest of task and original key. Both completions reference one occurrence.                                                                           |
| End versus advance, carryover versus reply                 | Hold the entire action, including generated rows, for explicit review.                                                                                                                                                |
| Attachment                                                 | Verify the binary digest before exposing any linked record.                                                                                                                                                           |
| Undo or decision                                           | Publish a fresh checked action. An intervening change invalidates a stale choice. Incompatible peer decisions require review.                                                                                         |

Two independent topics can have the same normalized name after sync. Store both originals by UUID so later edits and linked tasks retain their owners. The workspace adds short IDs only to matching display names, including archived topics. It reserves literal names first and resolves prefix collisions in UUID order. Equal topic positions also sort by UUID. The rename field shows the original title. Local creation and renaming still reject duplicate names.

The prose comparison treats each line as literal text. It cannot infer semantic equivalence, preserve independent rich-text structure or safely combine overlapping paragraph edits.

## Deletion decisions

Selective removal of test data competes with new references to any removed record. A review includes links, estimates and focus sessions. Keeping those references restores their original parents and planned days first. An unexpected database cascade aborts the transaction, including when a later local edit added a reference outside the held group.

| Situation            | Result                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Uncontested removal  | Apply the original deletion markers with local revision references. Foreground recycle retention still controls visibility. |
| Edit versus deletion | Hold the competing group and show both outcomes. Rows withdrawn by a structural choice appear in the comparison.            |
| Expired recycle item | Retain identity markers and history. No peer-based compaction or automatic resurrection occurs.                             |
| Invalid references   | Roll back the transfer. Keep the source queue available for diagnosis.                                                      |

## Connection states

The workspace keeps the local-only state in **Sync center**. Connection notices, conflicts and unavailable status remain visible outside the file menu. Each window reads its local delivery record on focus and after hosted pairing, sign-out or a manual hosted exchange. While a connection is active, it rechecks every four seconds. Disconnected windows recheck every 30 seconds to pick up pairing changes made elsewhere. These reads use the local owner only. A WebDAV transfer requires two observations of the same revision with WebDAV already paired, outstanding work or no prior acknowledgement, and no known conflict or connection error. A completed exchange alone cannot confirm a newer edit. Only the verified queue state may show **Synced**.

| Local evidence                                      | UI and recovery                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| No enabled provider                                 | Saved locally. Pair explicitly after comparing repository and history.                                                                |
| Awaiting first acknowledgement or outstanding work  | Sync pending. Sync now retries the durable queue.                                                                                     |
| Verified acknowledgement, no outstanding known work | Synced with confirmation time. This describes the latest exchange. An unavailable remote count remains explicitly unavailable.        |
| Unresolved proposals                                | Review changes. Deferral needs no write. The owner checks revision and receipt identity before applying a choice.                     |
| Provider or identity failure                        | Check connection. Investigate the stored diagnostic and compare history. Never delete the queue to silence a failure.                 |
| Switching method or destination                     | Require disconnect, completed delivery and an empty review list. The host verifies a safety copy before enabling the new destination. |

A provider cannot acknowledge a disconnected connection or replace a confirmed set with an older one. A restored file missing confirmed IDs requires review. Backup verification is independent of every status above.
