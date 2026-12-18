# Check a native change before pushing

Run **`npm run check:all`** from the project root. Exit 0 means the checks available for this host passed. Any failed expectation or missing tool returns a nonzero exit code. Windows and macOS results remain separate. A Linux run covers the core and static shell checks. It cannot certify either desktop build.

## Start with a clean checkout

1. Install Git, Node.js 24 and rustup. CI pins Node 24.17.0. Use GCC and G++ on Linux, Visual Studio Build Tools with Desktop development with C++ on Windows or the system Command Line Tools on macOS. The separate Windows [desktop launch check](../../CONTRIBUTING.md#build-the-desktop-picker) uses the GNU host.
2. Select Rust 1.100.1 in the shell. In Bash on Linux or macOS run `export RUSTUP_TOOLCHAIN=1.100.1`. In PowerShell use `$env:RUSTUP_TOOLCHAIN = "1.100.1-x86_64-pc-windows-msvc"`.
3. Install the selected compiler with `rustup toolchain install 1.100.1 --profile minimal --component rustfmt,clippy,llvm-tools-preview`. On Windows replace the version with `1.100.1-x86_64-pc-windows-msvc`.
4. Run `npm ci --ignore-scripts` and `npx playwright install chromium webkit`. Ensure the browser system libraries are present. Windows uses installed Edge by default. Rust resolves the committed Cargo lockfiles on first build.
5. Run `npm run check:all`. In PowerShell use `npm.cmd` and `npx.cmd` if script wrappers are blocked. No signing material, provider credentials or personal repository is needed.

On Windows, the GNU distribution lacks the profiler runtime required by coverage. The separate native launch job still exercises GNU. On macOS, WebKit uses Option-Tab and Shift-Option-Tab for keyboard navigation across buttons with default keyboard settings.

## Find and fix a failure

| Evidence | Focused replay and remedy |
| --- | --- |
| Browser checks | Run `npm run check`. Fix types, JSDoc and failing tests before reducing a scenario. Use `npm run format` to apply Prettier. |
| Translation | Run `npx vitest run tests/translations.test.ts`. Restore missing English keys and placeholders. Repeat with long labels, plural forms and an English interface showing a German calendar date. Keep labels separate from stored values. |
| Native checks | Run `npm run build -- --fixtures` followed by `node scripts/native-quality.mjs`. Reinstall the missing component if the toolchain check fails. |
| Offline browser-to-Rust workflow | Run `npm run test:workflow` with `DAYMARK_BROWSER=chromium`. Check the first unsuccessful Playwright step and the compiled Rust service response. |
| Operation drift | Review `native-core/operations.json`, then run `node scripts/operations.mjs` to regenerate the renderer operation names. |
| Dependency direction | Run `node --test scripts/native-quality.test.mjs`. Move SQL to a storage adapter, pass plain domain values across UI boundaries and put credential access behind the host. Check the printed source and target. |
| Rust formatting or API | In the reported crate run `cargo fmt`, then `cargo clippy --locked --all-targets -- -D warnings`. Describe private and public declarations, include a meaningful Errors section on fallible public functions and give any narrow suppression a reason. Run `cargo test --locked --doc` for core examples. |
| Cognitive score | Extract a named operation or split the module. Both languages enforce 15 per function and 80 per file, including tests. Inspect the reported worst location and rerun the failing group. |
| Missing tests | Add a focused test that exercises the actual missed code. A missing file, empty denominator or score below the per-file minimum fails even if the total passes. |
| Guide | Run `npm run docs:check`. Repair links and use [this short guide](../user/plan-an-action.md) as the example for outcome, numbered steps, result and recovery. |

## Runner use

Pull requests run one read-only Linux job per head revision. Pushes to `main` verify the integrated revision on Linux. Each job runs the Rust calibration and the portable suite with Chromium. Feature pushes and marking a draft ready have no separate job. The browser matrix, native launch, native quality and standalone calibration workflows are available by manual dispatch. For a repeated browser check, run `npm run e2e -- --repeat-each=10` locally.

Keep the desktop checks deferred until the [qualification checkpoint](https://github.com/julianhoelz94/daymark-desktop/issues/65). An omitted desktop job supplies no platform evidence. A failed Linux job must be fixed before requesting desktop review.

## Interpreting the evidence

[Browser checks](../../.github/workflows/check.yml) measure each runtime TypeScript file at 90% statements, lines and functions and 85% branches. [Native checks](../../.github/workflows/native-quality.yml) run the same native script on both standard platforms by default. To retest a platform-specific failure, select only that platform in the manual workflow. For example, use `gh workflow run native-quality.yml --ref BRANCH -f platform=windows` after pushing the fix. They test the Tauri wrapper without launching it, then use offline Chromium against the Rust service in a separate test process. The [native launch workflow](../../.github/workflows/native.yml) reports launch evidence separately. The jobs use read-only checkout permissions and do not upload repositories, profiles or raw logs.

The [Rust gate](../../scripts/native-quality.mjs) measures **90% lines and functions per source file** in `native-core/src`. A separate instrumented build includes both unit and integration test processes. Fresh LLVM profiles are removed after the run. The desktop framework, build scripts, test harnesses and analyzer are outside the core runtime coverage denominator. Their maintained Rust sources remain in readability checks. Only generated Cargo target trees and Tauri schemas are excluded from Rust readability. The [calibration](rust-quality.md) documents the outstanding branch, statement, macro and parser limitations.

The [fault checks](../../scripts/native-quality/faults.mjs) use a disposable source tree and synthetic examples. They require the intended failure reason for bad formatting, missing documentation, forbidden dependencies, cognitive scores of 16 and 81, an untested module, stale bindings and a broken guide. Static dependency checks cover direct source references. Review aliases, generated code, dynamic access and indirect dependencies manually.

To reproduce CI, check out the failing commit, select the same OS, toolchain and `DAYMARK_BROWSER`, then set `DAYMARK_SEED` to the printed number and run `npm run check:all`. Record only synthetic seed, revision, tool versions, failing rule, location and scores. Confirm both platforms independently before merging.
