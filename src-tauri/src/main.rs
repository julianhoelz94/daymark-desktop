//! Offline desktop entry point for window-bound local repository commands.
#![cfg_attr(all(windows, not(feature = "smoke")), windows_subsystem = "windows")]

use tauri::{WebviewWindowBuilder, webview::NewWindowResponse};

mod controller;
mod dialogs;
mod navigation;
#[cfg(feature = "smoke")]
mod smoke;

/// Create exactly one window with local navigation and no permission to open popups.
///
/// # Errors
/// Returns the native build error if the window or its web view cannot start.
fn open_picker(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let builder = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
        .on_navigation(|url| navigation::local_picker(url.as_str(), cfg!(windows)))
        .on_new_window(|_, _| NewWindowResponse::Deny);
    #[cfg(feature = "smoke")]
    let builder = smoke::instrument(builder)?;
    builder.build()?;
    Ok(())
}

/// Show a local remedy even if no web view exists. Never display raw paths or diagnostics.
fn fail(message: &str) -> ! {
    if cfg!(feature = "smoke") {
        eprintln!("{message}");
    } else {
        rfd::MessageDialog::new()
            .set_title("Daymark")
            .set_description(message.trim())
            .set_level(rfd::MessageLevel::Error)
            .show();
    }
    std::process::exit(1)
}

/// Check the installed runtime before constructing the picker. Never start a downloader.
fn main() {
    #[cfg(windows)]
    if tauri::webview_version().is_err() {
        fail(include_str!("../locales/en/webview2.txt"));
    }
    const STARTUP: &str = include_str!("../locales/en/startup.txt");
    let app = controller::install(tauri::Builder::default())
        .setup(|app| {
            // Tauri panics on an error returned by setup. Provide the recovery dialog first.
            if controller::configure(app).is_err() || open_picker(app).is_err() {
                fail(STARTUP);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|_| fail(STARTUP));
    app.run(controller::on_run_event);
}
