# Daymark Desktop testing pipeline

**[Daymark Desktop](daymark-desktop.md) · 18 December 2026**

Protect one workflow first. Take meeting notes, create a linked task, move it to Monday and recover everything on another computer without an account. Extend that scenario to the same person editing on Windows and macOS at once.

**Current scope.** The desktop repository starts with an offline browser prototype backed by temporary SQLite files. The first end-to-end test creates a meeting and task, changes the plan and verifies the restored result in a new browser profile. The [native picker](../technical/native-picker.md) has its own startup checks. Provider services and installers remain future work.

## When tests run

Use [GitHub Actions](https://v2.tauri.app/distribute/pipelines/github/) and run the complete available suite locally before pushing. Keep each suite runnable with a documented command in the desktop workspace. Pin toolchains and dependencies. The times below are initial feedback targets for warm builds. Measure them in stage 1.

| Trigger | Jobs and order | Required result |
| --- | --- | --- |
| Local change | Format, lint, type-check and run affected unit tests. | Aim for feedback within 60 seconds. Print one command to reproduce a failure. |
| Before every push | Inspect the staged changes for private content. Run the full local check with documentation, complexity, coverage, integration, build and offline end-to-end tests. Repeat affected scenarios with fresh seeds. | Fix failures locally before sending the commit to GitHub. Include the evidence in the pull request. |
| Pull request | Run static checks, unit tests, SQLite integration and UI tests in parallel. Compile the native app on Windows and macOS and run the short offline scenario on each. | Require all jobs for the current commit before merging. Aim for 15 minutes. Cancel superseded runs. |
| Merge to main | Build both platforms, exercise all desktop workflows and run the API with disposable PostgreSQL, WebDAV and simulated identity and Drive services. | Publish an internal test build only after all jobs pass. Stop promotion on failure. |
| Nightly and on demand | Run longer two-device, crash, restore, compatibility, accessibility and performance tests. Vary timing and data seeds. | Report the first failing step and reproducible seed. Block releases with unresolved failures in critical workflows. |
| Release candidate | Rerun all required suites for the candidate commit. Build production installers in a protected job, sign, notarize on Mac and test the final packages. | Require the [release checklist](#release-checklist) and maintainer approval before publishing those exact files. |

Keep plugin compatibility checks independent. Recreate recurrence, meeting identity and working-hours cases with synthetic input and document intentional differences.

## Maintainability and documentation

| Requirement | Acceptance |
| --- | --- |
| Readability | Maximum cognitive complexity of 15 per function and 80 per file, including tests and scripts. Prefer small named operations and explicit entity, service, controller and storage boundaries. Review naming and data flow even when scores pass. |
| Code documentation | Check every maintained source file, named function, method and type. Explain purpose, parameters, results and any failure or side effect that affects callers. Use JSDoc and Rust documentation. Reject missing descriptions and stale signatures. |
| Coverage | Require at least 90% of statements, lines and functions and 85% of branches in each runtime TypeScript file. Include unexecuted files. Measure native code separately when introduced. Cover every identified data-loss, authorization and recovery path with a specific test. |
| Technical documentation | Update command contracts, architectural decisions, schema changes, migration and rollback instructions in the same change. A new contributor must be able to reproduce the workflow from a clean checkout. |
| User documentation | Write every guide top-down. Start with the outcome, then the shortest numbered steps, the expected result and one recovery hint if needed. Keep technical rationale in developer docs. Check links and concision automatically and walk through the steps in the UI. |
| Backlog | Use GitHub Issues with a user outcome, priority, acceptance checks, test plan and documentation impact. Link each pull request to an issue. The primary contributor maintains the backlog, runs local checks, inspects CI and records remaining limitations. |

## What to automate

| Layer | Tools and checks |
| --- | --- |
| Code and interfaces | TypeScript, lint, JSDoc, Rust formatting, Clippy, Rust documentation and dependency checks. Enforce the cognitive complexity limits of 15 per function and 80 per file. Regenerate command types and fail on drift. Reject direct SQL in controllers and framework imports in the domain. |
| Domain and services | Vitest and Rust unit tests with a fixed clock. Cover German dates, Berlin daylight-saving changes, workday shifts across New Year, multiple planned days, recurring exceptions, child dependencies, follow-ups, closed states and grouped undo. Distinguish zero hours from missing hours. |
| Storage and import | Use temporary SQLite files and the real migrations. Reopen after every recovery test. Import synthetic Markdown and SQLite vaults separately. Compare IDs, links, daily totals, resources and hashes. Verify the source tree is byte-for-byte unchanged. |
| Interface | Use Testing Library with [mocked Tauri commands](https://v2.tauri.app/develop/tests/mocking/) for form validation, wrapping notes, focus order and errors. Test keyboard-only entry, status labels without color, zoom, high contrast and empty states. |
| Desktop | Drive a real test build with [WebdriverIO’s embedded Tauri provider](https://v2.tauri.app/develop/tests/webdriver/) on Windows and macOS. Use the actual command bridge, Rust worker and SQLite. Cover clipboard, shortcuts, tabs, detached windows, cross-week drags and restart. |
| Network | Start the sync API against an empty PostgreSQL database for each run. Test two isolated clients with separate device IDs, files and queues. Use disposable WebDAV storage and controlled responses for OAuth and Drive. Reject cross-repository access, revoked devices and invalid credentials. |

The standalone Tauri driver lacks macOS support. Enable the embedded driver only in a dedicated test build. Check the production dependency graph and packaged app for automation plugins, test commands, open driver ports and seeded repositories. Keep the intentional hidden fixture generator behind its normal warning and backup flow.

## First automated scenario

1. Block external network access and start with a clean profile. Create an empty repository. Fail if Daymark requests sign-in or tries to contact a service.
2. Enter a meeting topic and a long reply by keyboard. Create an action, attach an image, plan Friday and set a separate Wednesday deadline. Open the task in a second window and follow its action link back to the exact point.
3. Drag the plan to Monday across the week boundary. Verify both windows, undo with Ctrl+Z or ⌘Z, then repeat the move. Confirm the deadline never changes.
4. Save a local backup. Close the app and restore in a fresh profile with networking still blocked. Confirm the reply, Monday plan, Wednesday deadline, meeting and task IDs, both link directions and image hash. Verify the restored copy cannot send changes.
5. On the main branch, exchange the backup between OS jobs in both directions. Open each copy offline and repeat the same assertions. Use only generated test data.

## Failure and recovery tests

Inject a failure at a known step. Restart with the same files, retry the operation and check the final records against the expected result.

| Risk | Exercise | Pass condition |
| --- | --- | --- |
| Partial write | Kill the worker during action creation, a batch move, a migration or fixture insertion. Simulate a full disk and a second app opening the same file. | Each transaction is complete or absent. Drafts recover to their last saved point. A failed safety backup blocks the operation. |
| Broken backup | Unplug a drive, truncate a snapshot, supply the wrong key, interrupt a Drive upload, exhaust quota or expire WebDAV credentials. | The last verified version survives. Other destinations still work. Retrying creates one version. Restore never damages the active file. |
| Divergent edits | Disconnect two clients. Edit different fields, then the same deadline. Race a reply with postponement and complete one recurring occurrence twice. Drop acknowledgements and replay messages. | Independent edits survive. Both conflicting values remain available. No unapproved carryover appears. One successor exists. After resolution both clients converge. |
| Stale or unsafe sync | Reject a stale WebDAV write, ignore conditional requests, roll back the server, switch providers or reconnect an older offline client. | Unsafe WebDAV permits backups only. Incompatible histories pause transfers, retain pending work and offer review. No silent overwrite occurs. |
| Upgrade or cutover | Open every supported old schema, an unknown newer one and a corrupt file. Change the same record in the pilot and source vault. | Verified backups precede migration. Unsupported writes stop. Import reports both edits, missing links and unmatched records before approval. |
| Accidental disclosure | Open pasted HTML and malicious links, attempt commands from the wrong window, export diagnostics and restore a trial copy. | No script gains native access. Synthetic secret markers stay out of logs, exports and reports. The trial copy inherits no remote connections. |

For convergence, compare normalized records by stable ID, including relationships, resource hashes, conflict decisions and deletion markers. Exclude local settings, caches and device-specific delivery state. Compare with the expected records too, so both clients losing the same edit fails the test.

## Release checklist

- Install on clean Windows and Mac machines for each supported architecture. Record OS, WebView and build versions. Test the Windows offline installer with WebView2 absent where supported. Verify signatures and Mac notarization. Repeat the offline scenario on the final installers using native controls or a recorded manual walkthrough.
- Upgrade from the last supported release while a second device is offline. Verify drafts, backup, reconnect and recovery to a compatible file. Check keyboard navigation, screen readers, notifications, clipboard formats and sleep/resume on both systems.
- Restore a local, WebDAV and Google Drive backup on a clean device. Use isolated test accounts for real provider checks. Exercise authorization, revocation and reconnection. Run a Windows-to-Mac sync session and restore the hosted database in an isolated environment. Never use a personal vault or production server.
- Run the [performance targets](daymark-desktop.md#performance-targets) on fixed hardware with a reproducible 10,000-task repository. Record median and p95 over at least 30 runs per operation on each platform. Require p95 meeting creation below one second and verify the other budgets. Investigate missed targets on the same hardware before promotion.
- Check the [developer tool safeguards](daymark-desktop.md#release-checks) and complete a workweek pilot. Record results, remaining issues, installer hashes and approval. Publish only verified artifacts. Any rebuild requires a fresh check of the new files.

## Failures and evidence

Use [read-only workflow permissions](https://docs.github.com/en/actions/reference/security/secure-use) by default. Keep signing keys and provider credentials in separate [protected environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Never give pull-request code access to these secrets. Generate fictional fixtures with a fresh random seed per run. Print the seed for replay. Never copy, sample, anonymize or derive test data from a real vault. Keep private paths, backups, logs, screenshots and database files out of the public repository.

The change author investigates failures. Save sanitized test reports, platform versions, timings and synthetic screenshots for 14 days. Preserve release evidence with the release. A retry helps diagnosis and cannot erase a failed assertion. Require a regression test for every data-loss fix. Never waive a failed restore, privacy, migration or convergence check.

## Rollout

| [Build stage](daymark-desktop.md#8-build-order) | Testing deliverable |
| --- | --- |
| 1 | Prove both native runners, command contracts, SQLite restart and a minimal meeting-to-task test. Record baseline times. |
| 2 | Require the complete offline scenario before the local pilot. Add cross-OS restore and multiple-window checks. |
| 3–4 | Add workflow parity, import, provider, fault injection and two-device tests as each feature lands. Gate each remote option independently. |
| 5–6 | Extend keyboard, accessibility, export and performance suites. Run the nightly recovery matrix. |
| 7 | Rehearse upgrade, recovery and signed release from the exact candidate. Keep a reproducible checklist for the next release. |
