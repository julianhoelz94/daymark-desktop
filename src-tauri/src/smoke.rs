//! Dedicated hosted-runner build. Communicate via inherited pipes, never a listening port.
use std::io::{self, Write};
use std::path::PathBuf;
use tauri::{App, Manager, WebviewWindowBuilder, Wry, webview::PageLoadEvent};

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

/// Report the WebView version, wait off the event loop and request a normal shutdown.
fn wait_for_quit(app: tauri::AppHandle) {
    let version = tauri::webview_version().unwrap_or_else(|_| "unknown".into());
    println!("DAYMARK_READY {version}");
    let mut line = String::new();
    let ok = io::stdout().flush().is_ok()
        && io::stdin().read_line(&mut line).is_ok()
        && line.trim() == "QUIT";
    app.exit(if ok { 0 } else { 1 });
}

/// Verify the active picker on page load. The last reopen exercises a missing key and 200% text.
///
/// # Errors
/// Refuse to run without a disposable profile supplied by the CI harness.
pub fn instrument(builder: Picker<'_>) -> Result<Picker<'_>, std::env::VarError> {
    let profile = std::env::var("DAYMARK_SMOKE_PROFILE")?;
    #[cfg(windows)]
    let builder = builder.data_directory(profile.into());
    #[cfg(not(windows))]
    let _ = profile;
    let extended = std::env::var("DAYMARK_SMOKE_RUN").as_deref() == Ok("reopen-2");
    let check = include_str!("../../tests/support/smoke-ready.js");
    let script = if extended {
        format!(
            "{}\n;{check}",
            include_str!("../../dist/native-long/picker.js")
        )
    } else {
        check.to_string()
    };
    Ok(builder
        .on_page_load(move |window, event| {
            if event.event() == PageLoadEvent::Finished && window.eval(&script).is_err() {
                window.app_handle().exit(1);
            }
        })
        .on_document_title_changed(|window, title| match title.as_str() {
            "DAYMARK_FAILED" => window.app_handle().exit(1),
            "DAYMARK_READY" => {
                let app = window.app_handle().clone();
                std::thread::spawn(move || wait_for_quit(app));
            }
            _ => {}
        }))
}
