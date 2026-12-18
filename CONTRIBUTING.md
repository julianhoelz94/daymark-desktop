# Contributing to Daymark

Start with a small [GitHub issue](https://github.com/julianhoelz94/daymark-desktop/issues). Describe the user's goal, a failing example, acceptance criteria and which documentation changes. Keep each pull request focused on one outcome.

## Set up

Use Node.js 24 and Git. Follow the [native toolchain setup](docs/technical/native-quality.md) for Rust 1.100.1, a platform compiler and LLVM tools. From the repository root, run the following commands. In PowerShell, use `npm.cmd` and `npx.cmd` if script wrappers are blocked.

~~~sh
npm ci --ignore-scripts
npx playwright install chromium webkit
npm run check:all
git config --local core.hooksPath .githooks
~~~

Windows uses Edge by default. Other systems use Chromium. Set `DAYMARK_BROWSER` to `chromium` or `webkit` to choose a managed engine. The local pre-push hook repeats the full suite. On Linux, install the Playwright system dependencies as needed.

## Build the desktop picker

Use Node 24, Git and rustup. For Windows x64, put MinGW-w64 GCC and its binutils on PATH and use the GNU Rust host. On a Mac use the system Command Line Tools with the macOS SDK and the native Rust host. Rustup can install these compiler components once in a connected development environment.

~~~sh
# Windows x64, in PowerShell
rustup toolchain install 1.100.1-x86_64-pc-windows-gnu --profile minimal --component rustfmt,clippy,llvm-tools-preview
$env:RUSTUP_TOOLCHAIN = "1.100.1-x86_64-pc-windows-gnu"

# macOS, in a shell
rustup toolchain install 1.100.1 --profile minimal --component rustfmt,clippy,llvm-tools-preview
export RUSTUP_TOOLCHAIN=1.100.1
~~~

After the relevant platform setup, run the following from the project root. Nothing in this sequence opens the desktop app.

~~~sh
npm ci --ignore-scripts
npm run build -- --fixtures
cd src-tauri
cargo fmt --check
cargo clippy --locked --all-targets --features smoke -- -D warnings
cargo test --locked
cargo build --release --locked
~~~

For a manual check on a disposable offline test machine, launch `./target/release/daymark-desktop` on macOS or `.\target\release\daymark-desktop.exe` on Windows. Keep `WebView2Loader.dll` beside the Windows executable. If the DLL is missing, recopy both build outputs. If the WebView2 Runtime is absent, use Microsoft's [Evergreen Standalone Installer](https://developer.microsoft.com/microsoft-edge/webview2/) for the target architecture from prepared media. The small web bootstrapper requires a connection. macOS supplies WebKit with the operating system.

Tauri is the candidate shell. Review the [platform decision](docs/technical/pilot-decision.md), [picker walkthrough](docs/user/choose-a-repository.md) and [hosted automation](docs/technical/native-automation.md) before testing. Keep native launches on isolated machines. Never use a personal profile or repository.

## Exercise the desktop workflow without opening Daymark

Run `npm run test:workflow` for the offline UI and native storage checks. Playwright loads the bundled desktop document, and a disposable Rust process receives commands through pipes. It tests durable commits, interrupted sessions, conflicting windows, drafts and a verified restore. Replay with `DAYMARK_WORKFLOW_SEED=<printed seed>` in the environment. Repeat with `DAYMARK_BROWSER=webkit`. The real WebView, platform dialogs and Tauri IPC require the [native jobs](.github/workflows/native.yml).

Use `node scripts/operations.mjs` after changing the [operation list](native-core/operations.json). Read the [quality guide](docs/technical/native-quality.md) for the combined gate. Generated coverage, temporary profiles and databases must stay out of commits and CI uploads.

## Try the preview

Run `npm run preview` after setup. A disposable browser session starts with an empty in-memory SQLite database. Use [the meeting guide](docs/user/plan-an-action.md). Close the preview window to finish. Never enter private content.

## Make a change

1. Choose a ready issue. Create a short-lived `codex/` branch and write a failing test. Use [the architecture guide](docs/technical/architecture.md) to find the owning module.
2. Implement the smallest complete change. Keep cognitive complexity at most 15 per function and 80 per file. Document functions, types, inputs, outputs, errors and important side effects. Explain why a rule exists when it is easy to misunderstand.
3. Update technical documentation and a concise user guide in the same change. Put the result first, then numbered steps, the expected result and one useful recovery hint. Keep setup and architecture out of user instructions.
4. Run `npm run format`, `npm run check:all` and the relevant E2E scenario with a second seed. Check `git diff --cached` for unexpected content. Push only after local tests pass.
5. Open a draft PR linked to the issue. Report coverage, the hardest function and file, E2E evidence and limitations. Inspect all Actions jobs. Fix failures before merging. Confirm acceptance criteria and update the backlog.

A draft receives one Linux job for the portable checks. Marking it ready starts the platform jobs. Coordinate Windows and macOS evidence through [#65](https://github.com/julianhoelz94/daymark-desktop/issues/65) before doing so. See [runner use](docs/technical/native-quality.md#runner-use).

## Calibrate the Rust checks

Use an isolated checkout with Node.js 24, rustup and a C/C++ toolchain. The [Rust trial](docs/technical/rust-quality.md) checks synthetic examples independently of the app. Its CI reference platform is Ubuntu 24.04 with GCC. Run the following in a fresh Bash session.

~~~sh
rustup toolchain install 1.100.1 --profile minimal --component clippy,rustfmt,llvm-tools-preview
export RUSTUP_TOOLCHAIN=1.100.1
npm run rust:trial
~~~

Each deliberate rejection should be followed by a matching expectation for that group. [Read the results](docs/user/read-rust-trial.md) and rerun any failed group before pushing changes to the trial. Continue running the full `npm run check` for every push.

## Reproduce a failure

For changes to [meeting and planning commands](docs/technical/commands.md), run `npx vitest run tests/commands.test.ts tests/command-validation.test.ts tests/command-examples.test.ts`. Reuse the cases in `tests/support/command-cases.ts` for each new adapter.

Run `npm test` for coverage or `npm run e2e` for the offline UI. Copy the reported number into `DAYMARK_SEED` to reproduce a generated case. For example, in PowerShell, run `$env:DAYMARK_SEED = "42"` before the command. Clear the override after debugging. The next run chooses a fresh random seed.

The release process, coverage thresholds and future native checks are in the [testing plan](docs/plans/daymark-testing.md). For privacy, share only synthetic reproductions. Never submit vault contents, adapted real examples, database files, browser profiles, secrets or screenshots of private data.
