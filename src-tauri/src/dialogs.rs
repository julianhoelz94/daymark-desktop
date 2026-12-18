//! Native path selection. The WebView can request a dialog but cannot supply a path.

use std::path::PathBuf;

/// Ask the user to confirm changes that affect the current repository.
pub(super) fn confirm(kind: &str) -> bool {
    let description = match kind {
        "replace" => include_str!("../locales/en/restore.txt"),
        "upgrade" => include_str!("../locales/en/upgrade.txt"),
        "interrupted" => include_str!("../locales/en/interrupted.txt"),
        _ => return false,
    };
    rfd::MessageDialog::new()
        .set_title("Daymark")
        .set_description(description.trim())
        .set_level(rfd::MessageLevel::Warning)
        .set_buttons(rfd::MessageButtons::YesNo)
        .show()
        == rfd::MessageDialogResult::Yes
}

/// Use a native file picker and default to an unused name. Storage always rejects collisions.
#[cfg(not(feature = "smoke"))]
pub(super) fn selection(kind: &str) -> Option<PathBuf> {
    let dialog = rfd::FileDialog::new().set_title("Daymark");
    match kind {
        "addDestination" => dialog.pick_folder(),
        "preview" => dialog
            .add_filter("Daymark", &["daymark-backup", "daymark"])
            .pick_file(),
        "open" => dialog.add_filter("Daymark", &["daymark"]).pick_file(),
        "create" | "copy" => dialog
            .add_filter("Daymark", &["daymark"])
            .set_file_name("Daymark.daymark")
            .save_file(),
        "backup" => dialog
            .add_filter("Daymark", &["daymark-backup"])
            .set_file_name("Daymark.daymark-backup")
            .save_file(),
        _ => None,
    }
}

/// Use only the disposable profile for the hosted test driver.
#[cfg(feature = "smoke")]
pub(super) fn selection(kind: &str) -> Option<PathBuf> {
    super::smoke::selection(kind)
}

/// Explain the affected destination only in a local dialog. Never include a path in driver logs.
#[cfg(not(feature = "smoke"))]
pub(super) fn backup_failure(path: &std::path::Path) {
    rfd::MessageDialog::new()
        .set_title("Daymark")
        .set_description(format!(
            "{}\n{}",
            include_str!("../locales/en/backup-failed.txt"),
            path.display()
        ))
        .set_level(rfd::MessageLevel::Error)
        .show();
}
