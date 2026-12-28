//! Restrict each local document to its own host-side session. Never block the UI event loop.

#[cfg(not(feature = "smoke"))]
mod capture;
mod lifecycle;
#[cfg(not(feature = "smoke"))]
mod screens;
mod transfer;
pub(crate) use lifecycle::on_run_event;

use super::{dialogs, navigation};
use daymark_core::{
    Result,
    session::{Choice, Sessions, operation},
    storage,
};
use serde_json::Value;
use std::sync::{
    Mutex, MutexGuard,
    atomic::{AtomicU64, Ordering},
};
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder, webview::NewWindowResponse};

/// Single serialized command queue across all active file owners.
type Registry = Mutex<Sessions>;

/// Access the platform-owned registry. A failed worker cannot continue mutating data.
fn sessions(app: &tauri::AppHandle) -> Result<MutexGuard<'_, Sessions>> {
    app.state::<Registry>()
        .inner()
        .lock()
        .map_err(|_| "host_unavailable")
}

/// Apply the same navigation and popup policies to every new window.
fn second_window(window: &WebviewWindow, edit: Option<&Value>) -> Result<Value> {
    /// Never reuse a destroyed window's label.
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let app = window.app_handle();
    let mut config = app.config().app.windows[0].clone();
    config.label = format!("workspace-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let builder = WebviewWindowBuilder::from_config(app, &config)
        .map_err(|_| "host_unavailable")?
        .on_navigation(|url| navigation::local_picker(url.as_str(), cfg!(windows)))
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some(view) = edit {
        sessions(app)?.detach(window.label(), &config.label, view)?;
    } else {
        let mut host = sessions(app)?;
        host.dispatch(
            window.label(),
            serde_json::json!({"kind":"newWindow"}),
            Choice::None,
        )?;
        host.attach(window.label(), &config.label);
    }
    if builder.build().is_err() {
        let mut host = sessions(app)?;
        host.undo_detach(window.label(), &config.label);
        host.close(&config.label);
        return Err("host_unavailable");
    }
    Ok(Value::Null)
}

/// Never roll back a hot journal in the original file. Recovery needs a second user selection.
fn recover(window: &WebviewWindow, source: &std::path::Path, request: Value) -> Result<Value> {
    if !dialogs::confirm("interrupted") {
        return Ok(Value::Null);
    }
    let Some(destination) = dialogs::selection("copy") else {
        return Ok(Value::Null);
    };
    storage::recover_copy(source, &destination)?;
    sessions(window.app_handle())?.dispatch(window.label(), request, Choice::File(&destination))
}

/// Handle local tab commands only from a live window. The smoke build never claims OS shortcuts.
fn tab_action(window: &WebviewWindow, request: Value) -> Result<Value> {
    let app = window.app_handle();
    if app.get_webview_window(window.label()).is_none() {
        return Err("host_unavailable");
    }
    if request["edit"]["kind"] == "detach" {
        return second_window(window, Some(&request["edit"]));
    }
    #[cfg(feature = "smoke")]
    {
        sessions(app)?.dispatch(window.label(), request, Choice::None)
    }
    #[cfg(not(feature = "smoke"))]
    {
        capture::tabs(window, request)
    }
}

/// Resolve dialog authority on the worker before entering the short-lived registry lock.
fn route(window: WebviewWindow, request: Value) -> Result<Value> {
    let kind = operation(&request)?;
    if kind == "newWindow" {
        return second_window(&window, None);
    }
    if kind == "tabs" {
        return tab_action(&window, request);
    }
    let secure = sessions(window.app_handle())?.protected(window.label());
    if secure && kind == "saveResource" && !dialogs::confirm("readable") {
        return Ok(Value::Bool(false));
    }
    let selected = dialogs::selection(transfer::prompt(kind, &request["command"], secure));
    let choice = match selected.as_deref() {
        Some(path) => Choice::File(path),
        None if kind == "portable"
            && request["command"]["kind"] == "write"
            && dialogs::confirm("readable") =>
        {
            Choice::Confirmed
        }
        None if dialogs::confirm(kind) => Choice::Confirmed,
        None => Choice::None,
    };
    let app = window.app_handle();
    if app.get_webview_window(window.label()).is_none() {
        return Err("host_unavailable");
    }
    let result = sessions(app)?.dispatch(window.label(), request.clone(), choice);
    if matches!(kind, "remote" | "hosted") {
        return transfer::launch(&window, result?);
    }
    if kind == "openBookmark" {
        if let Some(url) = result?["url"].as_str() {
            dialogs::open_link(url)?;
        }
        return Ok(Value::Null);
    }
    #[cfg(not(feature = "smoke"))]
    if let (Err(_), "backup", Some(path)) = (&result, kind, selected.as_deref()) {
        dialogs::backup_failure(path);
    }
    if let (Err("interrupted"), "open", Some(path)) = (&result, kind, selected) {
        return recover(&window, &path, request);
    }
    result
}

/// Hold only the calling window's slot during a dialog. Other windows can still save.
fn single_command(window: WebviewWindow, request: Value) -> Result<Value> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    lifecycle::begin(&window)?;
    let action = match request["kind"].as_str() {
        Some("tabs") => request["edit"]["kind"].as_str().unwrap_or_default(),
        Some("close") => "close",
        _ => "",
    }
    .to_owned();
    let result = route(window, request);
    lifecycle::finish(&app, &label, if result.is_ok() { &action } else { "" })?;
    result
}

/// Execute a command for the authentic invoking window, off the platform event loop.
///
/// # Errors
/// Returns a stable failure code without native paths, notes or diagnostic text.
#[tauri::command]
pub(super) async fn daymark(window: WebviewWindow, request: Value) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || single_command(window, request))
        .await
        .map_err(|_| "host_unavailable")?
}

/// Install only the local entry point and clean up bindings on native window destruction.
pub(super) fn install(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    #[cfg(not(feature = "smoke"))]
    let builder = builder.manage(capture::Capture::default());
    builder
        .manage(Registry::default())
        .manage(Mutex::new(lifecycle::Activity::default()))
        .invoke_handler(tauri::generate_handler![daymark])
        .on_window_event(lifecycle::event)
}

/// Bind device-only state to the application profile, or the synthetic directory for smoke checks.
///
/// # Errors
/// Fail startup when the host cannot establish an isolated device profile.
pub(super) fn configure(app: &tauri::App) -> std::result::Result<(), Box<dyn std::error::Error>> {
    #[cfg(feature = "smoke")]
    let profile = std::path::PathBuf::from(std::env::var("DAYMARK_SMOKE_PROFILE")?);
    #[cfg(not(feature = "smoke"))]
    let profile = app.path().app_local_data_dir()?;
    let mut registry = sessions(app.handle())?;
    registry.set_draft_folder(profile.join("drafts"));
    registry.set_trial_folder(profile.join("trials"));
    registry.set_backup_folder(profile.join("backups"));
    drop(registry);
    #[cfg(not(feature = "smoke"))]
    {
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let mut last_backup_check = std::time::Instant::now();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(5));
                screens::check(&handle);
                if last_backup_check.elapsed().as_secs() >= 60 {
                    last_backup_check = std::time::Instant::now();
                    if let Ok(mut registry) = sessions(&handle) {
                        registry.tick_schedules();
                    }
                }
            }
        });
    }
    Ok(())
}
