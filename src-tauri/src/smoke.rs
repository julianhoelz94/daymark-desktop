//! Test-only native driver. It uses inherited pipes and has no network listener.
use std::{
    io::{self, Write},
    path::PathBuf,
};
use tauri::{App, Manager, WebviewWindow, WebviewWindowBuilder, Wry, webview::PageLoadEvent};

/// Builder for the single, local repository picker.
type Picker<'a> = WebviewWindowBuilder<'a, Wry, App>;

/// Substitute only the file dialog. No path supplied by the renderer is accepted.
pub(crate) fn selection(kind: &str) -> Option<PathBuf> {
    let path = match kind {
        "create" | "open" => "primary.daymark",
        "backup" | "preview" => "transfer.daymark-backup",
        "copy" => "restored.daymark",
        _ => return None,
    };
    Some(PathBuf::from(std::env::var_os("DAYMARK_SMOKE_PROFILE")?).join(path))
}

/// Flush the current marker and wait off the event loop for the next controller instruction.
fn expect_line(expected: &str) -> bool {
    let mut line = String::new();
    io::stdout().flush().is_ok()
        && io::stdin().read_line(&mut line).is_ok()
        && line.trim() == expected
}

/// Emit a fixed startup failure without forwarding OS or WebView diagnostics.
fn startup_failure(window: &WebviewWindow, stage: &'static str) {
    println!("DAYMARK_FAILED {stage}");
    let _ = io::stdout().flush();
    window.app_handle().exit(1);
}

/// Dispatch the real UI scenario after the runner has measured idle memory.
fn drive(window: WebviewWindow, script: &str) {
    let Ok(version) = tauri::webview_version() else {
        return startup_failure(&window, "engine");
    };
    println!("DAYMARK_READY {version}");
    let ok = expect_line("RUN") && window.eval(script).is_ok() && expect_line("QUIT");
    window.app_handle().exit(if ok { 0 } else { 1 });
}

/// Forward only bounded protocol markers. A script error can never print raw UI or database text.
fn changed(window: WebviewWindow, title: &str, script: &str) {
    if title == "DAYMARK_READY" {
        let script = script.to_owned();
        std::thread::spawn(move || drive(window, &script));
    } else if title == "DAYMARK_FAILED" {
        startup_failure(&window, "startup");
    } else if title.len() <= 80
        && (title.starts_with("DAYMARK_FAILED ") || title.starts_with("DAYMARK_DONE "))
        && title
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b' ' | b'_'))
    {
        println!("{title}");
        let _ = io::stdout().flush();
    }
}

/// Verify the active picker on page load. The last reopen exercises a missing key and 200% text.
///
/// # Errors
/// Refuse to run without the test case and disposable profile supplied by the CI harness.
pub fn instrument(builder: Picker<'_>) -> Result<Picker<'_>, Box<dyn std::error::Error>> {
    let profile = std::env::var("DAYMARK_SMOKE_PROFILE")?;
    #[cfg(windows)]
    let builder = builder.data_directory(profile.into());
    #[cfg(not(windows))]
    let _ = profile;
    let case: serde_json::Value = serde_json::from_str(&std::env::var("DAYMARK_SMOKE_CASE")?)?;
    let flow = include_str!("../../tests/support/native-flow.js");
    let script = format!("window.daymarkCase = {case};\n{flow}");
    let check = include_str!("../../tests/support/smoke-ready.js");
    let ready = if case["run"] == "zoom" {
        format!(
            "{}\n;{check}",
            include_str!("../../dist/native-long/picker.js")
        )
    } else {
        check.to_owned()
    };
    Ok(builder
        .initialization_script(include_str!("../../tests/support/native-flow-network.js"))
        .on_page_load(move |window, event| {
            if event.event() == PageLoadEvent::Finished && window.eval(&ready).is_err() {
                startup_failure(&window, "startup");
            }
        })
        .on_document_title_changed(move |window, title| changed(window, &title, &script)))
}
