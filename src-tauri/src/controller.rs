//! Restrict each local document to its own host-side session. Never block the UI event loop.

use super::{dialogs, navigation};
use daymark_core::{
    Result,
    session::{Choice, Sessions, operation},
    storage,
};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::{
    Mutex, MutexGuard,
    atomic::{AtomicU64, Ordering},
};
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder, webview::NewWindowResponse};

/// Single serialized command queue across all active file owners.
type Registry = Mutex<Sessions>;

/// Refuse concurrent dialogs or commands from a window awaiting confirmation.
type Pending = Mutex<HashSet<String>>;

/// Access the platform-owned registry. A failed worker cannot continue mutating data.
fn sessions(app: &tauri::AppHandle) -> Result<MutexGuard<'_, Sessions>> {
    app.state::<Registry>()
        .inner()
        .lock()
        .map_err(|_| "host_unavailable")
}

/// Apply the same navigation and popup policies to every new window.
fn second_window(window: &WebviewWindow) -> Result<Value> {
    /// Never reuse a destroyed window's label.
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let app = window.app_handle();
    let mut config = app.config().app.windows[0].clone();
    config.label = format!("workspace-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let builder = WebviewWindowBuilder::from_config(app, &config)
        .map_err(|_| "host_unavailable")?
        .on_navigation(|url| navigation::local_picker(url.as_str(), cfg!(windows)))
        .on_new_window(|_, _| NewWindowResponse::Deny);
    sessions(app)?.attach(window.label(), &config.label);
    if builder.build().is_err() {
        sessions(app)?.close(&config.label);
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

/// Resolve dialog authority on the worker before entering the short-lived registry lock.
fn route(window: WebviewWindow, request: Value) -> Result<Value> {
    let kind = operation(&request)?;
    if kind == "newWindow" {
        return second_window(&window);
    }
    let selected = dialogs::selection(kind);
    let choice = match selected.as_deref() {
        Some(path) => Choice::File(path),
        None if dialogs::confirm(kind) => Choice::Confirmed,
        None => Choice::None,
    };
    let app = window.app_handle();
    if app.get_webview_window(window.label()).is_none() {
        return Err("host_unavailable");
    }
    let result = sessions(app)?.dispatch(window.label(), request.clone(), choice);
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
    let pending = app.state::<Pending>();
    let label = window.label().to_owned();
    if !pending
        .lock()
        .map_err(|_| "host_unavailable")?
        .insert(label.clone())
    {
        return Err("repository_busy");
    }
    let result = route(window, request);
    pending
        .lock()
        .map_err(|_| "host_unavailable")?
        .remove(&label);
    if app.get_webview_window(&label).is_none() {
        sessions(&app)?.close(&label);
    }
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
    builder
        .manage(Registry::default())
        .manage(Pending::default())
        .invoke_handler(tauri::generate_handler![daymark])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Ok(mut state) = sessions(window.app_handle())
            {
                state.close(window.label());
            }
        })
}
