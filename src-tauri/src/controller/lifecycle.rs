//! Coordinate native close with the renderer without holding SQLite locks on the UI thread.
use super::sessions;
use daymark_core::Result;
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, RunEvent, WebviewWindow, Window, WindowEvent};

/// Short-lived bookkeeping only. Never hold this lock across IPC, file access or dialogs.
#[derive(Default)]
pub(super) struct Activity {
    /// Exactly one active command per renderer.
    busy: HashSet<String>,
    /// Renderers that have registered a draft flush handler.
    editors: HashSet<String>,
    /// Windows waiting for a command or dialog before the close request can reach the renderer.
    closing: HashSet<String>,
}

/// Guard against reentrant native dialogs and overlapping commands from one window.
pub(super) fn begin(window: &WebviewWindow) -> Result<()> {
    let activity = window.state::<Mutex<Activity>>();
    let mut state = activity.lock().map_err(|_| "host_unavailable")?;
    if !state.busy.insert(window.label().into()) {
        return Err("repository_busy");
    }
    Ok(())
}

/// Notify a mounted workspace, or repeat the normal close on a picker after a pending dialog.
fn ask(window: &WebviewWindow, active: bool) {
    if active {
        let _ = window.eval("window.dispatchEvent(new Event('daymark-close'))");
    } else {
        let _ = window.close();
    }
}

/// Clear the command guard before sending another close event or destroying an acknowledged window.
pub(super) fn finish(app: &AppHandle, label: &str, action: &str) -> Result<()> {
    let activity = app.state::<Mutex<Activity>>();
    let mut state = activity.lock().map_err(|_| "host_unavailable")?;
    state.busy.remove(label);
    match action {
        "check" => {
            state.editors.insert(label.into());
        }
        "close" | "leave" => {
            state.editors.remove(label);
        }
        _ => (),
    }
    let closing = state.closing.remove(label);
    let active = state.editors.contains(label);
    drop(state);
    if let Some(window) = app.get_webview_window(label) {
        if action == "leave" {
            window.destroy().map_err(|_| "host_unavailable")?;
        } else if closing {
            ask(&window, active);
        }
    } else {
        sessions(app)?.close(label);
    }
    Ok(())
}

/// A native close may arrive during a transaction, dialog, text composition or a scheduled backup.
pub(super) fn event(window: &Window, event: &WindowEvent) {
    #[cfg(not(feature = "smoke"))]
    super::capture::observe(window, event);
    let activity = window.state::<Mutex<Activity>>();
    let Ok(mut state) = activity.lock() else {
        return;
    };
    let label = window.label();
    match event {
        WindowEvent::CloseRequested { api, .. } if state.busy.contains(label) => {
            api.prevent_close();
            state.closing.insert(label.into());
        }
        WindowEvent::CloseRequested { api, .. } if state.editors.contains(label) => {
            api.prevent_close();
            drop(state);
            if let Some(view) = window.get_webview_window(label) {
                ask(&view, true);
            }
        }
        WindowEvent::Destroyed => {
            state.busy.remove(label);
            state.editors.remove(label);
            state.closing.remove(label);
            drop(state);
            let app = window.app_handle().clone();
            let label = label.to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(mut registry) = sessions(&app) {
                    registry.close(&label);
                }
            });
        }
        _ => (),
    }
}

/// macOS Quit can bypass CloseRequested. Route a user quit through every live window first.
pub(crate) fn on_run_event(app: &AppHandle, event: RunEvent) {
    if let RunEvent::ExitRequested {
        code: None, api, ..
    } = event
    {
        let activity = app.state::<Mutex<Activity>>();
        let guarded = activity
            .lock()
            .is_ok_and(|s| !s.busy.is_empty() || !s.editors.is_empty());
        if guarded {
            api.prevent_exit();
            let windows = app.webview_windows();
            tauri::async_runtime::spawn_blocking(move || {
                for window in windows.into_values() {
                    let _ = window.close();
                }
            });
        }
    }
}
