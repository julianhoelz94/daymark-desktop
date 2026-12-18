# Milestone 2 offline rehearsal

**Decision.** Continue testing with generated records on the portable stack. Keep Windows and macOS on hold for [native qualification](https://github.com/julianhoelz94/daymark-desktop/issues/65). Neither platform is cleared for daily use. The [full pilot](https://github.com/julianhoelz94/daymark-desktop/issues/29) requires both transfer directions. Production migration requires a separate review even after a successful pilot.

The desktop document was loaded offline in Chromium and WebKit on Debian 13. Each test used a disposable folder and a Rust worker backed by SQLite. The search timing test uses an in-memory generated snapshot so it can separate indexing from retrieval. No personal data, provider account or desktop launch is involved. The review links the exact tested Git revision, Linux check and measurements.

## Run the rehearsal

Start with the [local toolchain](../../CONTRIBUTING.md) and generated work only. Run `npm run rust:trial` and `npm run check:all`. To replay the integrated scenario, set `DAYMARK_WORKFLOW_SEED=9fcd421e` and `DAYMARK_SCHEDULE_SEED=249122826`. Run `npm run test:workflow` with `DAYMARK_BROWSER=chromium` and again with `DAYMARK_BROWSER=webkit`. Omit seeds to exercise new records. Set `DAYMARK_CAPTURE_PILOT=1` for local screenshots. Never upload the profile directories.

| Step | Evidence to inspect | Blocking failure |
| --- | --- | --- |
| [Start empty and create two topics](../../tests/workflow/pilot.spec.ts) | Keyboard entry, matching task names, a cross-topic reference, archive and restore, correct owner bars, no external browser requests | An extra task, wrong owner or unexpected request |
| [Write a meeting](../../tests/workflow/agenda.spec.ts) | One editor, two replies to the first point, a note, a decision, one unanswered question after restart, automatic save without Enter | Lost text, duplicate reply, wrong count or an action linked to the wrong reply |
| [Use two views](../../tests/workflow/desktop.spec.ts) | Reopen an acknowledged draft after a forced stop, preserve selection on detach and return, resolve simultaneous changes explicitly | Silent overwrite, a missing draft or changes crossing file boundaries |
| [Plan the week](../../tests/workflow/week.spec.ts) | Move Friday to Monday, retain Tuesday and the Thursday deadline after a time-zone change. Check [wrap and zoom](../../tests/workflow/layout.spec.ts) with a seven-day calendar | Truncated text, a changed deadline or inaccessible day |
| [Search two repositories](../../tests/workflow/search.spec.ts) | Reopen the exact edited answer beside the calendar. No stale or foreign results | A wrong record ID or stale match |
| [Restore offline](../../tests/workflow/schedule.spec.ts) | Miss a scheduled run, check both destinations, copy a verified version to a clean profile and compare the attachment digest. The [independent inspector](../../tests/workflow/driver.spec.js) checks SQLite identity, dates, links and exact bytes | Partial data, two deliveries for the same pending version or a changed digest |
| [Try a generated copy](../../tests/workflow/trial.spec.ts) | Confirm a verified safety copy before creation. Roll back to the original and retain separate edits | An altered original, inherited delivery settings or lost edits |

## Measurements and remaining checks

Use a quiet host. Set `DAYMARK_AGENDA_TIMING=1` and `DAYMARK_CHECK_SEARCH_TARGET=1`. Run the [confirmation](../../tests/workflow/agenda.spec.ts) and [search](../../tests/workflow/search-timing.spec.ts) cases with the workflow configuration. Record the seed, revision, engine and sample count. Report slow runs, the initial index time and the 95th percentile of each distribution. Shared CI checks correctness and logs timing independently of machine load.

1. **Data protection.** In [#65](https://github.com/julianhoelz94/daymark-desktop/issues/65), test each native launch, abrupt termination, protected upgrade, physical volume loss and a missed run after sleep. Take a verified, closed synthetic backup from Windows to macOS and then reverse the direction with a fresh backup. Compare SHA-256 before and after each transfer. Confirm preview cancellation preserves the target, an independent copy gets a new identity, and every topic, point, reply, task, occurrence, planned day, deadline, link and attachment still matches the source.
2. **Usability.** In [#29](https://github.com/julianhoelz94/daymark-desktop/issues/29), run the same workflow using real keyboard composition, clipboard, drag, 200% zoom, a screen reader and system dialogs on each qualified platform. Review keyboard focus and reading order. Measure process startup separately. Trace the app and WebView helpers through shutdown with providers disconnected.
3. **Known limits.** The app must be open to run a scheduled check. Slow volumes can delay queued edits. Draft checkpoints and backups are unencrypted. Keep a second copy off the device. Browser-level network and text-scale checks cannot establish process-wide isolation or native accessibility. Record a separate decision for each platform and stop on any recovery discrepancy.
