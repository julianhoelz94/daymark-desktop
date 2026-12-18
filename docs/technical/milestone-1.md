# Milestone 1 results

**Keep Tauri 2 for the prototype. Hold the offline pilot on both platforms.** The desktop implementation and the portable checks are ready for review. Only synthetic data may be used. The [platform decision](pilot-decision.md) lists the evidence still required for [#65](https://github.com/julianhoelz94/daymark-desktop/issues/65).

## Reproduce the results

Follow the [setup instructions](../../CONTRIBUTING.md), then run `npm run rust:trial` and `npm run check:all`. On Linux repeat `npm run e2e` and `npm run test:workflow` with `DAYMARK_BROWSER=webkit`. Keep the printed seeds to replay a failure. The following observations came from a disposable Linux workspace.

| Work | What the tests established | Limits |
| --- | --- | --- |
| [Picker](native-picker.md) and [commands](commands.md) · #10, #11 | English fallback, long labels, German dates, optional plans, independent deadlines and safe retries. | The browser cannot qualify an installed WebView or physical keyboard. |
| [Rust calibration](rust-quality.md) and [quality checks](native-quality.md) · #12, #13 | Rejected deliberate failures at the complexity, documentation, dependency and coverage boundaries. | Linux measures the portable Rust core. The shell still requires platform checks. |
| [Portable format](portable-repository.md) and [ownership](ownership.md) · #14, #15 | Checked compatibility, identity, matching paths, read-only opens, lock contention, two repositories and window isolation. | Native dialogs, removable media and process behavior still need device tests. |
| [Meeting actions](native-meetings.md) and [automation](native-automation.md) · #16, #17 | Chromium and WebKit exercised the Rust service through a local pipe. Independent SQLite queries found the expected reply, linked action, deadline and exact PNG bytes. A process stopped inside a transaction left the saved reply and no partial action. | Unsubmitted fields live in memory. Desktop input, release isolation and network behavior require separate evidence. |
| [Backups and restore](native-recovery.md) · #18, #19 | Tested interrupted upgrades, corrupt and stale candidates, cancellation, preview, protected replacement and independent copies. | Both transfer directions remain open. Local files and backups are unencrypted. |
| [Two-device experiment](sync-trial.md) · #20 | Replayed 23 synthetic tests with seeds 42 and 43. Continue testing the hosted change log. Hold conditional WebDAV editing and limit unsafe endpoints to backup evaluation. | No live provider or external account was used. |
| [Pilot decision](pilot-decision.md) · #21 | The audit withholds approval when a result, a transfer or a recovery check is missing. | Reassess both platforms on one revision before the [pilot](https://github.com/julianhoelz94/daymark-desktop/issues/29). |

## Browser timings

Each cell gives the median and nearest-rank p95 in milliseconds over 30 fresh synthetic profiles on [revision 027dc96](https://github.com/julianhoelz94/daymark-desktop/commit/027dc961fa05e286d9436709f7a722ccaea57a09). The Debian 13 x86-64 host used a Xeon Platinum 8370C with four CPU equivalents and a 16 GiB memory limit. The seed was 563228705. The last series ran during compilation.

| Browser | Picker | Meeting | Action with PNG | Move |
| --- | --- | --- | --- | --- |
| Chromium 161.0.8219.4 | 261 / 387 | 41 / 95 | 50 / 87 | 31 / 44 |
| WebKit 27.2 | 1434.5 / 1757 | 45 / 137 | 50 / 69 | 34.5 / 49 |
| WebKit 27.2 during compilation | 2145 / 4862 | 58.5 / 230 | 70 / 206 | 60.5 / 209 |

Picker time includes a new Rust debug worker and browser context in a running engine. Each edit ends at visible refresh, sampled every 10 ms. These measurements help reproduce regressions in the test setup. Native cold launch, idle memory, tab activation and native input latency remain unmeasured. Keep the existing estimates until qualification.
