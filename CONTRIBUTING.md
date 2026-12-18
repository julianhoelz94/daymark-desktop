# Contributing to Daymark

Start with a small [GitHub issue](https://github.com/julianhoelz94/daymark-desktop/issues). Describe the user's goal, a failing example, acceptance criteria and which documentation changes. Keep each pull request focused on one outcome.

## Set up

Use Node.js 24 and Git. From the repository root, run the following commands. In PowerShell, use `npm.cmd` and `npx.cmd` if script wrappers are blocked.

~~~sh
npm ci --ignore-scripts
npx playwright install chromium webkit
npm run check
git config --local core.hooksPath .githooks
~~~

Windows uses Edge by default. Other systems use Chromium. Set `DAYMARK_BROWSER` to `chromium` or `webkit` to choose a managed engine. The local pre-push hook repeats the full suite. On Linux, install the Playwright system dependencies as needed.

## Try the preview

Run `npm run preview` after setup. A disposable browser session starts with an empty in-memory SQLite database. Use [the meeting guide](docs/user/plan-an-action.md). Close the preview window to finish. Never enter private content.

## Make a change

1. Choose a ready issue. Create a short-lived `codex/` branch and write a failing test. Use [the architecture guide](docs/technical/architecture.md) to find the owning module.
2. Implement the smallest complete change. Keep cognitive complexity at most 15 per function and 80 per file. Document functions, types, inputs, outputs, errors and important side effects. Explain why a rule exists when it is easy to misunderstand.
3. Update technical documentation and a concise user guide in the same change. Put the result first, then numbered steps, the expected result and one useful recovery hint. Keep setup and architecture out of user instructions.
4. Run `npm run format`, `npm run check` and the relevant E2E scenario with a second seed. Check `git diff --cached` for unexpected content. Push only after local tests pass.
5. Open a draft PR linked to the issue. Report coverage, the hardest function and file, E2E evidence and limitations. Inspect all Actions jobs. Fix failures before merging. Confirm acceptance criteria and update the backlog.

## Calibrate the Rust checks

Use an isolated checkout with Node.js 24, rustup and a C/C++ toolchain. The [Rust trial](docs/technical/rust-quality.md) checks synthetic examples independently of the app. Its CI reference platform is Ubuntu 24.04 with GCC. Run the following in a fresh Bash session.

~~~sh
rustup toolchain install 1.100.1 --profile minimal --component clippy,rustfmt,llvm-tools-preview
export RUSTUP_TOOLCHAIN=1.100.1
npm run rust:trial
~~~

Each deliberate rejection should be followed by a matching expectation for that group. [Read the results](docs/user/read-rust-trial.md) and rerun any failed group before pushing changes to the trial. Continue running the full `npm run check` for every push.

## Reproduce a failure

Run `npm test` for coverage or `npm run e2e` for the offline UI. Copy the reported number into `DAYMARK_SEED` to reproduce a generated case. For example, in PowerShell, run `$env:DAYMARK_SEED = "42"` before the command. Clear the override after debugging. The next run chooses a fresh random seed.

The release process, coverage thresholds and future native checks are in the [testing plan](docs/plans/daymark-testing.md). For privacy, share only synthetic reproductions. Never submit vault contents, adapted real examples, database files, browser profiles, secrets or screenshots of private data.
