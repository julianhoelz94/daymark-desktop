# Read a Rust quality trial

Check that the proposed Rust checks catch difficult code, missing documentation and untested files.

## Steps

1. Open the **Rust quality trial** run for the commit in GitHub Actions. You can also [run the trial locally](../../CONTRIBUTING.md#calibrate-the-rust-checks).
2. In the summary, find the sample file, line, measured value and limit. For example, `tests/boundary.rs:2` should exceed the function limit of 15 by one.
3. Look for **matched expectations** after each of the three groups.

## Result

A passing run catches the deliberate mistakes and accepts the corrected samples. The trial uses generated examples only. It leaves your notes untouched and says nothing about your own repository's recoverability.

## If a group fails

Copy the printed `npm run rust:trial --` command with the group name into the project terminal. Compare the first unexpected measurement with the [reference results](../technical/rust-quality.md).
