# Verify the native workflow

Use [Native workflow](../../.github/workflows/native.yml) on disposable GitHub-hosted Windows and macOS runners. Select **Run workflow** for the revision and optionally enter a seed from an earlier job. Each job requires Node 24, the pinned Rust compiler and the [native prerequisites](../../CONTRIBUTING.md#build-the-desktop-picker). The Windows job uses GNU tools. The macOS window check uses Swift and AppKit. No signing key, external service account or personal repository is needed.

## Read the evidence

Treat each platform separately. Require both the native scenario and independent production launch for that revision. Missing, cancelled, skipped and failed checks leave that platform unverified. A passing job still needs the offline media and device exercises below.

| Step | Evidence |
| --- | --- |
| First launch | The [driver](../../src-tauri/src/smoke.rs) checks the focused picker and local font. The runner records the commit, OS, CPU, RAM, engine version, executable size, time from spawn to the usable picker and main-process resident bytes after two idle seconds. |
| Capture | The [UI scenario](../../tests/support/native-flow.js) tries opening a missing file, then creates a topic and two identically named meetings. It adds a wrapped German reply to the second and pastes a generated PNG into the linked action. It drags Friday to Monday, reverses that move with Ctrl+Z or ⌘Z, checks the original deadline and both committed revisions, then repeats the move with the date form. It renames the meeting, follows both links and saves a verified backup. |
| Restart | A fresh process reopens the original through the UI. A separate [read-only SQLite check](../../tests/support/native-flow-storage.js) verifies stable IDs, relationships, exact text, plan, deadline, PNG bytes, SHA-256, integrity and record counts after shutdown. |
| Restore | Another process cancels a preview, reopens it and saves an independent copy. The original backup digest and record IDs must survive. Repository and history IDs must change. |
| Zoom | The last process applies the [long translation](../../tests/support/long-picker.ts) to the mounted picker once. The [browser regression](../../tests/e2e/picker.spec.ts) repeats that injection and checks a single startup request, six controls, focus and English fallback. The native run checks visibility at 200% root text. |
| Production | The [release check](../../scripts/verify-release.mjs) inspects Cargo's normal dependency graph and executable markers. An attempted release with the driver enabled must fail at the build guard. A fresh process receives the same driver environment. It must open an OS window without a test handshake, create no repository and quit normally. |

Only the native file chooser is replaced by predetermined paths in the dedicated debug build. Button handlers, Tauri IPC, the worker, SQLite and recovery logic are the production implementations. The driver uses inherited pipes. It exposes no listening port or test command. The production check observes the native window externally and does not repeat the transaction through a release hook. Signed packages remain untested.

The job summary records the synthetic seed, monotonic timings and environment. The default is five fresh profiles. Set **samples** on a manual run to select 1–30. Only the first profile runs the additional restart, restore and enlarged-text phases. Every fresh measurement requires the complete capture and independent storage verification. A failure stops the report.

The `freshDebug` summary lists raw milliseconds, sample count, arithmetic median and nearest-rank p95 for process launch to picker readiness, saving a meeting, creating an action with an image, and moving the plan without an attachment write. The latter three measure button activation through visible refresh on the WebView clock, polling every 10 ms. Reopen, restore and zoom phases do not contribute placeholder zeroes. The new processes can share operating system caches. Exclude WebView subprocesses from the reported memory figure. Treat debug timings as preliminary measurements.

The [offline driver check](../../tests/workflow/driver.spec.js) replays the same scenario script through the Rust test pipe. For a diagnostic series, set `DAYMARK_DRIVER_SAMPLES=30` and `DAYMARK_DRIVER_SEED=563228705` in the environment before `npm run test:workflow`. This measures new browser contexts on a running engine and new Rust workers. Keep those numbers separate from desktop launches.

## Network and privacy boundaries

On Windows the [runner](../../tests/support/native-flow-process.js) creates an outbound block for the exact executable on active firewall profiles and removes the rule in cleanup. On macOS it launches under a process-specific IP restriction using the system sandbox. Missing prerequisites fail the job. The controller samples main-process sockets while idle and after the scenario. The [WebView observer](../../tests/support/native-flow-network.js) counts visible external resource loads and blocked external URLs from document initialization through scenario completion. Expected count is zero.

This is partial attribution. Short-lived sockets, background helper connections, DNS and shutdown traffic can escape observation. For qualification, disable networking on isolated OS images before launching and keep a process-attributed trace through shutdown. Include the WebView helpers. Record blocked and successful attempt counts by phase. On a clean supported Windows image also test the missing runtime remedy and offline WebView2 installation. Keep traces, database files, backups, native paths and browser profiles off GitHub.

## Diagnose a failed run

Run `node --test scripts/native-smoke.test.mjs` locally for protocol and rejection cases. These use disposable Node processes. After a release build, run `node scripts/verify-release.mjs path-to-executable` from the same checkout and toolchain for static checks only. These commands do not start a desktop app. Hosted release jobs require `--launch`. The exact build commands and paths are in the workflow.

- **Runner operation failed** indicates an OS prerequisite, network restriction, process measurement or window check failed. Confirm the named tool exists and is permitted on the runner.
- **Before readiness** means the process never signalled a usable picker. Check the build feature, runtime, local assets, keyboard focus and the Windows loader DLL.
- **Native assertion failed** identifies the UI operation. Replay that seed, then compare the affected command with the [meeting](native-meetings.md) or [recovery](native-recovery.md) tests. A pipe timeout alone cannot identify a storage bug.
- **Missing local storage**, changed IDs or a changed digest require investigation even when the displayed text looked correct. Never replace a failed native run with a browser result.

## Check the remaining device interactions

On each isolated machine, use Tab and Shift+Tab through the picker and meeting form. Enter accented German text using the system keyboard and an input method. Commit and cancel composition separately. Paste multiline text and a synthetic PNG from the system clipboard. An action from a reply accepts one PNG up to 1 MiB. Check wrapping, focus, clipping and saved content after restart. Move an action across a week boundary, undo the move and try cancelling a drag. The automated test dispatches DOM input, composition, clipboard, drag and keyboard events. It cannot certify hardware keys, OS clipboard conversions or physical drag targets. Mark unavailable interactions explicitly.

## Verify both transfer directions

1. On a clean offline test machine create a new disposable folder. Run `node scripts/native-smoke.mjs --fixture 42 path-to-disposable-folder`. This writes a new `sample.png` and prints the expected fields and hash. Create `primary.daymark` and follow the capture sequence above. Leave the first meeting empty. Paste the generated PNG into the action title before saving. Require an exact match to the printed hash. If the clipboard re-encodes the file, record that discrepancy. Create `transfer.daymark-backup` and close the original.
2. Transfer the verified backup on offline media. Compare its SHA-256 at both ends using `Get-FileHash` or `shasum -a 256`. On the other platform cancel preview once, then save an independent `restored.daymark`. Reopen it and follow both links. Close it before moving the copy back.
3. Place the returned copy beside the original synthetic file. Run `node scripts/native-smoke.mjs --handoff path-to-disposable-folder 42` to compare identities, dates, reply, links, resource bytes and hashes. The command opens existing files read-only. An absent, altered or unlinked PNG fails verification.
4. Repeat with the platforms reversed, fresh files and a new seed. Record OS, engine, revision and comparison results for each direction. Only synthetic evidence belongs in public summaries.
