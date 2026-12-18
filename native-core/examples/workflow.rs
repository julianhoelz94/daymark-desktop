//! Test-only pipe adapter for the offline browser-to-SQLite check. Never a Tauri dependency.

use daymark_core::{
    Result,
    session::{Choice, Sessions, operation},
};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::Path;

/// Replace only the system dialogs. Every accepted path is fixed within the disposable working directory.
fn route(host: &mut Sessions, message: Value) -> Result<Value> {
    let bad = "invalid_request";
    let label = message["window"].as_str().ok_or(bad)?;
    let request = &message["request"];
    let choice = match operation(request)? {
        "create" | "open" => Choice::File(Path::new("./primary.daymark")),
        "backup" | "preview" => Choice::File(Path::new("./transfer.daymark-backup")),
        "copy" => Choice::File(Path::new("./restored.daymark")),
        "newWindow" => {
            host.attach(label, "second");
            Choice::None
        }
        "replace" => Choice::Confirmed,
        _ => Choice::None,
    };
    host.dispatch(label, request.clone(), choice)
}

/// Read synthetic requests one at a time. Close all handles on EOF.
fn main() -> io::Result<()> {
    let mut host = Sessions::default();
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let reply = match route(&mut host, serde_json::from_str(&line?)?) {
            Ok(data) => json!({"data":data}),
            Err(error) => json!({"error":error}),
        };
        writeln!(output, "{reply}")?;
        output.flush()?;
    }
    Ok(())
}
