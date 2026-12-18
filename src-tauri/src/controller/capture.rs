//! Optional, process-only desktop capture. No global-shortcut plugin IPC is exposed to a webview.
mod routing;

use super::sessions;
use daymark_core::{Result, session::Choice};
use routing::{Key, Routing};
use serde_json::{Value, json};
use std::sync::{Mutex, MutexGuard, mpsc};
use tauri::{AppHandle, Manager, WebviewWindow, Window, WindowEvent, Wry};
use tauri_plugin_global_shortcut::{
    Builder, Code, GlobalShortcut, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
};

/// Stable renderer error. Native details and desktop window names stay here.
const UNAVAILABLE: &str = "capture_unavailable";

/// Only workers serialize preferences. A main-thread callback can still update focus
/// while a worker is waiting for the operating system to acknowledge a registration.
#[derive(Default)]
pub(super) struct Capture {
    /// At most one registration or preference change across all windows at once.
    changing: Mutex<()>,
    /// Never held during a host, plugin or window call.
    routing: Mutex<Routing>,
}

impl Capture {
    /// Read or update the confirmed binding and window history without waiting on the service.
    fn state(&self) -> Result<MutexGuard<'_, Routing>> {
        self.routing.lock().map_err(|_| UNAVAILABLE)
    }
}

/// Native events are authoritative even when focus moves to another application.
pub(super) fn observe(window: &Window, event: &WindowEvent) {
    let live = match event {
        WindowEvent::Focused(true) => true,
        WindowEvent::Destroyed => false,
        _ => return,
    };
    if let Ok(mut state) = window.state::<Capture>().state() {
        state.remember(window.label(), live);
    }
}

/// Raise just the selected live window. Do not retry in another window if this one vanishes.
fn raise(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_minimized()? {
        window.unminimize()?;
    }
    if !window.is_visible()? {
        window.show()?;
    }
    window.set_focus()?;
    window.eval("window.dispatchEvent(new Event('daymark-capture'))")
}

/// Always release the focus lock before an operation that can itself deliver a focus event.
fn notify(app: &AppHandle, key: Key, pressed: bool) {
    let label = app
        .state::<Capture>()
        .state()
        .ok()
        .and_then(|mut state| state.press(key, pressed));
    if let Some(window) = label.and_then(|label| app.get_webview_window(&label)) {
        let _ = raise(&window);
    }
}

/// Initialize the maintained plugin on the event loop only after the user opts in.
/// A platform refusal leaves the foreground shortcut and startup path intact.
fn install(app: &AppHandle) -> Result<()> {
    if app.try_state::<GlobalShortcut<Wry>>().is_some() {
        return Ok(());
    }
    let handle = app.clone();
    let (send, receive) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = send.send(handle.plugin(Builder::new().build()).is_ok());
    })
    .map_err(|_| UNAVAILABLE)?;
    if receive.recv() != Ok(true) {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

/// Never interpret a free-form key sequence or modifier supplied by a renderer.
fn accelerator(key: Key) -> Shortcut {
    let primary = if cfg!(target_os = "macos") {
        Modifiers::SUPER
    } else {
        Modifiers::CONTROL
    };
    let code = match key {
        Key::Space => Code::Space,
        Key::J => Code::KeyJ,
        Key::Y => Code::KeyY,
    };
    Shortcut::new(Some(primary | Modifiers::SHIFT), code)
}

/// Run on the command worker, outside both the file registry and native focus lock.
fn register(app: &AppHandle, key: Key, enabled: bool) -> Result<()> {
    install(app)?;
    let shortcut = accelerator(key);
    let manager = app.global_shortcut();
    if enabled {
        manager.on_shortcut(shortcut, move |app, _, event| {
            notify(app, key, event.state == ShortcutState::Pressed)
        })
    } else {
        manager.unregister(shortcut)
    }
    .map_err(|_| UNAVAILABLE)
}

/// Require exactly one reviewed suffix and the user's explicit enable/disable choice.
fn choice(edit: &Value) -> Result<(Key, bool)> {
    let bad = "invalid_request";
    let key = Key::parse(edit["value"].as_str().ok_or(bad)?)?;
    let enabled = edit["enabled"].as_bool().ok_or(bad)?;
    if edit.as_object().is_none_or(|fields| fields.len() != 3) || edit["kind"] != "globalCapture" {
        return Err(bad);
    }
    Ok((key, enabled))
}

/// Validate the calling window against the same writable, non-preview owner as the local
/// shortcut. A stale preference cannot silently enable some other operating-system chord.
fn toggle(window: &WebviewWindow, capture: &Capture, edit: &Value) -> Result<Value> {
    let (reviewed, enabled) = choice(edit)?;
    let app = window.app_handle();
    let request = json!({"kind":"tabs","edit":{"kind":"shortcut"}});
    let saved = sessions(app)?.dispatch(window.label(), request, Choice::None)?;
    if !window.is_focused().map_err(|_| UNAVAILABLE)? {
        return Err(UNAVAILABLE);
    }
    let local = Key::parse(saved.as_str().unwrap_or("space"))?;
    let (active, next) = {
        let mut state = capture.state()?;
        state.remember(window.label(), true);
        (
            state.active(),
            state.review(local, reviewed, enabled, cfg!(target_os = "macos"))?,
        )
    };
    if next != active {
        register(app, reviewed, enabled)?;
        capture.state()?.applied(next);
    }
    Ok(Value::Bool(enabled))
}

/// Serialize only the two device preference commands. Ordinary polling reads the last
/// confirmed state. The portable core never needs the plugin or a native window label.
pub(super) fn tabs(window: &WebviewWindow, request: Value) -> Result<Value> {
    let capture = window.state::<Capture>();
    let edit = &request["edit"];
    let command = edit["kind"].as_str();
    if matches!(command, Some("globalCapture" | "shortcut")) {
        let _guard = capture.changing.try_lock().map_err(|_| "repository_busy")?;
        if command == Some("globalCapture") {
            return toggle(window, &capture, edit);
        }
        if edit.get("value").is_some() && capture.state()?.active().is_some() {
            return Err("capture_changed");
        }
        return sessions(window.app_handle())?.dispatch(window.label(), request, Choice::None);
    }
    let check = command == Some("check");
    let mut result =
        sessions(window.app_handle())?.dispatch(window.label(), request, Choice::None)?;
    if check && let Ok(state) = capture.state() {
        result["globalCapture"] = Value::Bool(state.active().is_some());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// No path, window label, capture content or arbitrary accelerator is accepted.
    #[test]
    fn exact_consent() {
        let enable = json!({"kind":"globalCapture","enabled":true,"value":"space"});
        assert_eq!(choice(&enable), Ok((Key::Space, true)));
        for field in ["path", "window", "text"] {
            let mut invalid = enable.clone();
            invalid[field] = json!("other");
            assert!(choice(&invalid).is_err());
        }
        assert!(choice(&json!({"kind":"globalCapture","enabled":"true","value":"j"})).is_err());
        assert!(choice(&json!({"kind":"globalCapture","enabled":true,"value":"F1"})).is_err());
        assert_ne!(accelerator(Key::Space), accelerator(Key::J));
        assert_ne!(accelerator(Key::J), accelerator(Key::Y));
    }
}
