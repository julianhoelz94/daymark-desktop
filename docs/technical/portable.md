# Review and readable copies

## Reference case

Two topics share a single action through two meeting links. Plan it on Monday and Tuesday with a Friday deadline. As of Saturday expect one overdue task, zero completed tasks and one open follow-up. Completing it moves one task to Completed. One unanswered point counts once regardless of how often the meeting is referenced. Count one activity per committed change, even for multiple plans, linked creation or redelivery. A reported Monday with zero minutes contributes one reported day. A missing Tuesday contributes none. Focus sessions never create reported hours.

## Portable format 1

| File | Fidelity |
| --- | --- |
| index.md and topic folders | Relative paths to readable meetings, tasks and original resources |
| records.json | Snapshot of live data, typed links, plans, rules and IDs. External links retain identifiers only. |
| tasks.csv | One row per live occurrence, including all planned days, status and separate deadline |
| hours.csv | One row per reported calendar date, whole minutes and H:MM, including zero |
| resources | Original bytes. The JSON maps the original name and MIME type to the generated relative path. |
| manifest.json | Format version, revision, scope, omissions and each payload's relative path, byte count and SHA-256 |

UTF-8 throughout. CSV uses quoted cells with doubled quotes and CRLF rows. A leading apostrophe protects formula-like values. Use JSON for original text. Run `node scripts/verify-export.mjs <folder>` with Node 24 on an offline machine. The checker reads the files independently, without importing Daymark. A successful integrity check does not authenticate the author.

## Queries and retention

[Reports](../user/reports.md) read the live projection and revision-checked completion and stopped-session data. Completion uses the latest transition from another status in retained occurrence deltas. Missing history produces an undated result. The activity list pages backwards through retained timeline events, twenty at a time, groups by revision and includes each touched owner. Date filters use the device calendar for activity. There is no second event archive. Removed owners remain comparable while their deltas exist. The versioned device library has up to 32 definitions per repository, protected with the repository keys for encrypted files. It stays outside draft recovery and exports.

## Performance and privacy

Linux cloud, Xeon Platinum 8573C, four CPU quota, 16 GiB limit, Chromium, seed `87b0929e`, 10,000 synthetic tasks. Index 195.5 ms, visible search p95 27.6 ms over 40 queries against the 150 ms target. Reproduce with `DAYMARK_WORKFLOW_SEED=87b0929e DAYMARK_CHECK_SEARCH_TARGET=1 npm run test:workflow -- tests/workflow/search-timing.spec.ts`. Native timings remain separate.

Activate the version seven times in File options. Local diagnostics shows startupMs (navigation to picker), heapBytes if supported, typingP95Ms (input to animation frame), saveP95Ms (confirmed mutation round trip), searchP95Ms (index lookup), and tasks, meetings and resources counts. These eight numeric or null fields are the entire export. Nearest rank over the last 256 observations per clock, session only. Inspection and a disposable two-deadline simulation stay local. Restart resets access. No renderer network or telemetry.

## Verification

Follow the [export steps](../user/export.md). Transfer only the complete folder and standalone checker to another offline machine. Open the index, follow both directions of a task link, check a known original hash and reconcile a reported zero and a missing date against the source. Keep second-machine results distinct from a separate-directory rehearsal.
