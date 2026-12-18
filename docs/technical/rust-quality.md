# Rust quality checks for the native prototype

**[Decision trial #12](https://github.com/julianhoelz94/daymark-desktop/issues/12) · Proposed.** Keep the [TypeScript checks](../plans/daymark-testing.md#maintainability-and-documentation) unchanged. Use Clippy and rustdoc for documentation, a separate cognitive analyzer for readability and Rust's own LLVM tools for line and function coverage. This trial checks the tools against generated code. Applying the results to the application needs a separate review of the gaps below.

## Reproduce the decision

Follow the [setup instructions](../../CONTRIBUTING.md#calibrate-the-rust-checks) and run `npm run rust:trial`. The [isolated job](../../.github/workflows/rust-trial.yml) runs the same command with read-only permissions and writes its results to the Actions summary. Each group also runs independently. The [runner](../../scripts/rust-trial/index.mjs) generates fixed examples under an ignored, fresh directory and keeps them on an unexpected failure. No private inputs, external services or app launch are involved. A first build needs registry access.

| Command suffix after `npm run rust:trial --` | Synthetic file | Expected result | Local observation |
| --- | --- | --- | --- |
| `complexity` | `src/wrapper.rs`, `tests/boundary.rs` | Accept 15, reject 16 per function | 15 and 16 |
| `complexity` | `src/at_limit.rs`, `src/over_limit.rs` | Accept 80, reject 81 per file | 80 and 81, largest function 11 |
| `docs` | `api.rs` lines 3, 5, 9, 10 | One violation each, zero after repair | Missing public and private docs, missing Errors section, suppression without a reason. Four then zero |
| `docs` | `api.rs` line 14 | An assertion expecting 5 fails, 4 passes | One failing doctest then one passing doctest |
| `coverage` | `checked.rs` and `recovery/mod.rs` | Untested module must stay in both denominators | 1/1 vs 0/1 lines and functions. Both reach 1/1 with the second test |

## Readability

The [probe](../../tools/rust-quality/src/main.rs) reads the [rust-code-analysis](https://docs.rs/rust-code-analysis/0.0.25/rust_code_analysis/) 0.0.25 report. The [trial](../../scripts/rust-trial/complexity.mjs) uses `metrics.cognitive.sum` on each function and the whole file. Never add child totals to the file total. This would count closures twice. Missing files, functions or scores break the calibration. The file test uses eight independent functions to isolate the file limit.

- Two sequential conditions score 2. Nesting the second raises this to 3. Clippy's cognitive lint gave 3 to both at threshold 0 and offers no file total. Reject it as the sole gate. Cyclomatic complexity measures paths and cannot replace this score.
- A single condition inside a closure scores 2 in the closure and contributes 2 to its parent. Apply 15 to each. An async block adds no nesting increment and its condition counts once against the function.
- A macro expanding to a condition scores 0 at the call site. Review hand-written macros explicitly. Before enforcing the limit, compare expanded examples, nested methods and current Rust syntax with the compiler's item inventory. The pinned parser can silently miss newer syntax and does not resolve recursive calls.
- Exclude generated Cargo output under `target/` only. Keep maintained wrappers and tests in scope, including the analyzer's own entry point. Source-level analysis may count mutually exclusive platform code together. Split difficult code or document a reviewed exception with its exact scope.

## Documentation

The [documentation probe](../../scripts/rust-trial/docs.mjs) requires rustc's `missing_docs`, Clippy's `missing_docs_in_private_items`, `missing_errors_doc` and `allow_attributes_without_reason`, plus executed rustdoc examples. Compare codes, primary lines and the actual assertion failure. A compile error alone cannot satisfy a broken-example test.

Reviewers must still check that descriptions explain parameters, results, side effects and recovery, especially for private functions and types hiding a `Result`. A heading can be empty, an example can be ignored, and a reason string can be meaningless. A private implementation detail or a deliberately unused test helper can trigger noise. Require a narrow, justified exception and rerun the probe after changing lint policy.

## Coverage proposal

Adopt **90% lines and 90% functions per runtime module**, initially one module per source file. Compare unrounded counts. The [coverage probe](../../scripts/rust-trial/coverage.mjs) uses stable `rustc --test -C instrument-coverage` and the matching `llvm-profdata` and `llvm-cov export`. Build first without any call to the recovery function, then enable the recovery test with `--cfg with_recovery`. Each run has its own profile. The only source in the recovery directory remains in the first report with zero hits. The test harness itself is outside these runtime minima.

| TypeScript minimum per file | Rust evidence and follow-up |
| --- | --- |
| 90% statements | Unresolved. LLVM regions can span or divide statements. Compare source spans and statement counts on multiline functions before proposing a gate. |
| 90% lines and functions | Available for compiled modules. Compare a Cargo workspace's tracked sources to exported files across feature and platform builds, including never-linked modules, inline modules and generic specializations. Treat omissions and empty denominators as unresolved. |
| 85% branches | Unresolved. Both `if` expressions produced zero branch counters. Repeat with a pinned branch-capable compiler and one arm deliberately missed. Keep explicit recovery and failure tests in the meantime. |

## Cost and reproducibility

Use Rust 1.100.1 with Clippy, rustfmt and rustdoc from the same toolchain, LLVM 23.1.5 and Node.js 24. The [Cargo lockfile](../../tools/rust-quality/Cargo.lock) fixes the analyzer and parser dependencies. The standalone CLI's published lockfile includes a yanked channel dependency, so the trial uses the library with a separate lockfile. No analyzer ships with Daymark.

Rust and Clippy use MIT or Apache-2.0, LLVM uses Apache-2.0 with the LLVM exception, the analyzer uses MPL-2.0 and Node uses MIT with bundled notices. These allow commercial use without a tool license fee. Retain applicable notices when redistributing. Runner time and compilation still cost resources.

The reference job targets Ubuntu 24.04 with GCC and Node 24.17.0. Local evidence comes from Debian 13 x86-64, Node 24.22.3. Windows GNU and macOS need separate validation of compiler, linker and profile paths. Treat the observed timings as calibration data only.

With two Cargo jobs and other builds running, the initial locked debug build took 4 min 39 s after dependency download. Two local runs with Cargo offline agreed on all scores. The warm run took 2.195 s for readability and tool checks, 2.132 s for documentation and 0.840 s for coverage. Check the Actions summary separately for runner timings.
