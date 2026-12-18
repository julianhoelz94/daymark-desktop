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
    let selected;
    let choice = match operation(request)? {
        "tabs" if request["edit"]["kind"] == "detach" => {
            return host.detach(label, "detached", &request["edit"]);
        }
        "addDestination" => Choice::File(Path::new("./destination")),
        "open" if Path::new("open-trial").exists() => {
            let name = std::fs::read_to_string("open-trial").map_err(|_| bad)?;
            let name = name.trim();
            if Path::new(name).file_name().and_then(|v| v.to_str()) != Some(name) {
                return Err(bad);
            }
            selected = Path::new("./trials").join(name);
            Choice::File(&selected)
        }
        "create" | "open" if label == "other" => Choice::File(Path::new("./other/primary.daymark")),
        "create" | "open" => Choice::File(Path::new("./primary.daymark")),
        "backup" | "preview" => Choice::File(Path::new("./transfer.daymark-backup")),
        "copy" => Choice::File(Path::new("./restored.daymark")),
        "newWindow" => {
            host.dispatch(label, request.clone(), Choice::None)?;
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
    host.set_draft_folder("drafts".into());
    host.set_trial_folder("./trials".into());
    host.set_backup_folder("./settings".into());
    std::fs::create_dir_all("./destination")?;
    std::fs::create_dir_all("./other")?;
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
