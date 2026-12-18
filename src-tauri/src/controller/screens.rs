//! Repair an unreachable native window even while a modal or a preview suspends tab polling.
mod placement;

use placement::Rect;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Keep the OS's minimized and fullscreen states intact. Measure client decorations before
/// shrinking a window to fit a smaller display, since set_size accepts only inner dimensions.
fn recover(window: &WebviewWindow, areas: &[Rect]) -> tauri::Result<()> {
    if !window.is_visible()? || window.is_minimized()? || window.is_fullscreen()? {
        return Ok(());
    }
    let position = window.outer_position()?;
    let size = window.outer_size()?;
    let frame = Rect {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    let Some(target) = frame.recover(areas) else {
        return Ok(());
    };
    if window.is_maximized()? {
        window.unmaximize()?;
    }
    if frame.width > target.width || frame.height > target.height {
        let client = window.inner_size()?;
        let width = target
            .width
            .saturating_sub(frame.width.saturating_sub(client.width));
        let height = target
            .height
            .saturating_sub(frame.height.saturating_sub(client.height));
        window.set_size(PhysicalSize::new(width.max(1), height.max(1)))?;
    }
    window.set_position(PhysicalPosition::new(target.x, target.y))
}

/// A display can disappear without a move, resize or focus event in the orphaned window.
/// Requery native work areas on the worker. A transient failure retries on the next pass.
pub(super) fn check(app: &AppHandle) {
    let Ok(screens) = app.available_monitors() else {
        return;
    };
    let areas: Vec<_> = screens
        .iter()
        .map(|screen| {
            let bounds = screen.work_area();
            Rect {
                x: bounds.position.x,
                y: bounds.position.y,
                width: bounds.size.width,
                height: bounds.size.height,
            }
        })
        .collect();
    for window in app.webview_windows().into_values() {
        let _ = recover(&window, &areas);
    }
}
