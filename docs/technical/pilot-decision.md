# Offline pilot decision

**Hold on Windows and macOS.** Keep Tauri 2 as the prototype for [#21](https://github.com/julianhoelz94/daymark-desktop/issues/21). The Rust service gives both WebViews one implementation of the transaction and recovery rules. We still need evidence that actual Windows and Mac input, rendering and storage behave correctly together. The local service tests cannot answer that question.

| Required evidence for one commit | Windows | macOS | Next check |
| --- | --- | --- | --- |
| Native capture, replan and reopen | Missing | Missing | Run both jobs in [the native workflow](../../.github/workflows/native.yml) for [#17](https://github.com/julianhoelz94/daymark-desktop/issues/17). Link each job, revision and seed. |
| Independent release launch | Missing | Missing | Link the separate [production check](../../scripts/verify-release.mjs) from each job. Verify that no test handshake succeeds. |
| Clean offline startup and editor | Unverified | Unverified | Repeat the [device tests](native-automation.md) with a process trace, physical keyboard and native clipboard. |
| Last saved draft after interruption | Unverified | Unverified | Reproduce the [action interruption](#interrupt-a-write) under [#16](https://github.com/julianhoelz94/daymark-desktop/issues/16). |
| Restore received from the opposite OS | Mac → Windows missing | Windows → Mac missing | Complete the [two media transfers](native-automation.md#verify-both-transfer-directions) under [#19](https://github.com/julianhoelz94/daymark-desktop/issues/19). |
| Cold launch, meeting creation, local save | No samples | No samples | Collect the [measurements below](#measure-responsiveness). |
| Tab activation | Unavailable | Unavailable | Repeat when [tabs](https://github.com/julianhoelz94/daymark-desktop/issues/23) exist. |
| Platform decision | **Hold** | **Hold** | Rerun the evidence audit after reviewing each report. |

Track the deferred native work in [qualification checkpoint #65](https://github.com/julianhoelz94/daymark-desktop/issues/65) before starting the offline pilot. The [Milestone 1 results](milestone-1.md) include portable test findings and browser timings. The pending runs have no result links yet. The workflow and test links above describe how to obtain them. The [two-device trial](sync-trial.md) is a separate decision under [#20](https://github.com/julianhoelz94/daymark-desktop/issues/20). A live provider, an external account and a production installer are outside the offline gate. Use synthetic work even after a go decision.

## Reproduce the workflow

1. Build the candidate using the [contributor instructions](../../CONTRIBUTING.md). Use a new disposable profile and a generated seed for each OS. Disable networking and trace Daymark and WebView helpers through shutdown. Open the picker without signing in. Check forward and reverse focus, keyboard-only creation, German input, composition including cancellation, multiline paste, image paste and wrapping at 200% zoom.
2. Follow the [native capture sequence](native-automation.md). Save two identically named meetings. Leave the first empty. Save one point, one long reply and one linked action on the second. Move Friday 2 January 2032 to Monday 5 January, retaining the Wednesday 7 January deadline. Try drag, cancellation and Undo, then finish on Monday. Rename the second meeting, close normally, reopen, follow the task to its exact reply and follow the reverse link.
3. Save a verified backup. Restore on the other OS using a fresh offline profile. Check read-only preview, cancellation, an independent identity, the original record IDs, reply, links, plan, deadline and at least one generated resource byte for byte. Reopen while disconnected. Repeat in reverse with fresh inputs. Compare the closed files against [the independent fixture](../../tests/support/native-flow-storage.js). Agreement between two copies alone cannot detect a shared loss.

For the [attachment test](native-meetings.md#attach-one-clipboard-image), paste a generated PNG of at most 1 MiB into the new action's title field before saving. Compare the SHA-256 and exact bytes after restore. Drag the Friday plan to **Move to Monday**, then press Ctrl+Z on Windows or ⌘Z on Mac. Verify Friday returns with the same deadline. Use the date control to move it back to Monday. The prototype supports one undo for a move that did not merge existing assignments. Broader planner behavior belongs to [#30](https://github.com/julianhoelz94/daymark-desktop/issues/30). Keep the device checks open until physical input has been observed.

### Interrupt a write

Run the following on each platform from the same commit.

~~~sh
cargo test --locked --manifest-path native-core/Cargo.toml --test meetings interrupted_action_recovers_last_saved_reply
~~~

[The test](../../native-core/tests/meetings.rs) saves a multiline reply in a new file. A child exits immediately after inserting the action relationship, before commit. Recovery rolls back a separate copy. Verify the saved reply at revision 2, zero tasks, occurrences and links, unchanged activity and receipts, and exactly one successful retry. Also exercise the native recovery dialog on a disposable interrupted copy. Record any missing draft as a blocker. Unsubmitted fields live in window memory. Only the last saved content is covered by this crash guarantee.

### Measure responsiveness

Use the same revision, dataset and fixed hardware per platform. Record OS release, CPU, architecture, RAM, WebView version, build profile, clock, sample size, median and p95. Use monotonic timestamps in milliseconds. Repeat clean launches and edits. The [engineering targets](../plans/daymark-desktop.md#performance-targets) refer to p95.

| Operation | Interval | Target |
| --- | --- | --- |
| Cold startup | Spawn to interactive picker | < 2,000 ms |
| Meeting creation | Confirm to locally saved meeting with the next editable field focused | < 1,000 ms |
| Local save | Submit a typical task edit to durable commit, excluding attachments | < 100 ms |
| Tab activation | Select an open tab to restored interactive content | < 100 ms |

Select **samples** in the [native workflow](../../.github/workflows/native.yml) for up to 30 fresh debug runs. Collect `readyMs`, `meetingMs`, `actionMs` and `moveMs` from `freshDebug`. Use the attachment-free move for an end-to-end local save baseline. Save times include display refresh. Record that distinction in the method and keep these observations separate from commit latency. Small samples have unreliable tails. Use at least 30 runs per operation for the later [release checks](../plans/daymark-testing.md#release-checklist). Report target misses and record any blocking regression in the inventory.

## Audit reviewed evidence

Use Node 24. Save only sanitized evidence outside the checkout. The first command generates an unanswered form. Replace `FULL_COMMIT_SHA` with the independently chosen 40-character revision.

~~~sh
node scripts/pilot-decision.mjs --template > ../pilot.json
node --test scripts/pilot-decision.test.mjs
node scripts/pilot-decision.mjs FULL_COMMIT_SHA ../pilot.json
~~~

- Populate `windows` and `macos` using the job metadata. Set `os` to `win32` or `darwin`. Record the positive 32-bit fixture seed. For each `native`, `releaseSmoke`, `manual` and transfer `result`, record `revision`, an HTTPS report `url` and a boolean `passed`. Record both `fromRevision` and `toRevision` for every transfer. Require both endpoints to run the selected commit. Reuse the originating platform's seed in each direction.
- Set each `checks` entry to `true` only after observing it. Report actual `observed` values independently. The intended result has two meetings, one action, one link to meeting number two, `planned` equal to `["2032-01-05"]`, `deadline` equal to `"2032-01-07"` and zero outbound attempts. Keep IDs, paths, files and raw traces private.
- Enter `method` and `samplesMs` for each timing. Only unavailable tab activation may replace that object with `{"unavailable":"Tabs deferred to #23"}`. The [audit](../../scripts/pilot-decision.mjs) computes the arithmetic median, nearest-rank p95 and target comparison. Timing targets guide investigation at this stage.
- Record every unresolved failure in the applicable `blockers` array with a numeric GitHub `issue` and a short `reproduction`. Any entry holds that leg. A missing or failed transfer holds both platforms. A local failure holds its platform and the overall decision.
- Record `webviewBlocked` explicitly. For a blocking engine difference, repeat the failing interaction in Electron with the same commit, host service, OS, hardware, seed, profile conditions, input and assertions. Attach `electronComparison` in the same report format. Keep the hold until the underlying failure is addressed and one shell passes review.

The audit exits 1 on hold and 0 on go. It checks the submitted values offline. Reviewers must verify the linked reports and any corrective reruns before authorizing a pilot. Keep the [existing estimates](../plans/daymark-desktop.md#8-build-order) provisional. Timing and reliability evidence is insufficient to revise them.
