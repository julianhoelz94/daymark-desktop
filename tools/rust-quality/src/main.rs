//! Emit one analyzer report as JSON so the calibration can assert specific cognitive metrics.

use rust_code_analysis::{LANG, get_function_spaces};
use std::error::Error;
use std::path::PathBuf;

/// Read the Rust source named by the first argument and write its measurement tree to stdout.
///
/// # Errors
/// Returns an error for a missing or unreadable file, absent analysis or failed output.
fn main() -> Result<(), Box<dyn Error>> {
    let path = PathBuf::from(std::env::args_os().nth(1).ok_or("expected a Rust file")?);
    let source = std::fs::read(&path)?;
    let report =
        get_function_spaces(&LANG::Rust, source, &path, None).ok_or("missing Rust report")?;
    serde_json::to_writer(std::io::stdout(), &report)?;
    Ok(())
}
