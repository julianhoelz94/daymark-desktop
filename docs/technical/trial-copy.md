# Local trial copies

The [optional trial](../user/trial-copy.md) adds fictional records to a detached copy after verifying a local safety backup. The original receives no write command. The separate [current-file operation](health.md) requires its own preview, acknowledgement and verified rollback image.

## Generation and replay

[Generator 1](../../native-core/src/session/trial/generate.rs) takes only a 32-digit lowercase hexadecimal seed, a reference day and the version. For a fresh proposal the host supplies OS randomness and the renderer supplies today's local calendar date. A replay requires all three inputs. SHA-256 over these inputs drives invented syllables, text, dates and role-specific record IDs. Generation needs no repository, clipboard, account, path, clock or network handle. Future changes to these rules require a new generator version.

The graph contains two topics, one meeting, an answered point, a pending point, two tasks and occurrences, a planned day, a separate deadline, a reply action, a cross-topic reference and one attached text resource. Replaying reconstructs the same records and links. The append step applies the normal topic collision policy with a numeric suffix. It aborts on a record ID collision. Repository, history and batch IDs are fresh each time.

## Write and return

1. The [renderer](../../native-ui/trial.ts) counts seven semantic activations in memory. Preview supplies no path. The [session](../../native-core/src/session/trial.rs) binds a one-use token to the exact generated graph, window, device folder and verified inventory. The user must acknowledge this proposal. Cancel, replacement, failure and close invalidate it.
2. The serialized host rejects active sibling windows, nested trials and changed inventories. It publishes a verified safety backup under the device's private trials folder. [Recovery](../../native-core/src/recovery/trial.rs) reopens that envelope, compares its inventory, changes both logical identities and clears previous retry receipts on a private candidate.
3. One transaction writes the graph, one activity and the batch marker. Verify committed records through a separate connection before no-clobber publication. A failed operation can leave a verified safety backup or an unpublished stage. Preserve the backup. Never rename a stage into use.
4. The portable batch marker identifies trials after restart. Scheduled backup preferences stay outside the file. The trial starts no deliveries, reminders or timers. An adjacent device-only JSON record binds the two identity pairs and original path. Rollback rechecks both identities and switches to the original while preserving every saved trial edit. A moved or changed original requires manual selection.

## Verification

Run the following on synthetic profiles only.

~~~sh
cargo test --locked --manifest-path native-core/Cargo.toml --lib --test trial
npx vitest run tests/trial.test.ts
npm run test:workflow
~~~

The [offline workflow](../../tests/workflow/trial.spec.ts) checks keyboard reveal, cancellation, production assets, a saved edit, process restart, return, original bytes and observed browser requests. Browser checks do not establish native network silence. Windows and macOS qualification remains tracked in [#65](https://github.com/julianhoelz94/daymark-desktop/issues/65).
