//! Native path selection. The WebView can request a dialog but cannot supply a path.

use std::path::PathBuf;

/// Ask the user to confirm changes that affect the current repository.
pub(super) fn confirm(kind: &str) -> bool {
    let description = match kind {
        "readable" => include_str!("../locales/en/readable.txt"),
        "openBookmark" => include_str!("../locales/en/bookmark.txt"),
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
        "folder" => dialog.pick_folder(),
        "readKey" => dialog
            .set_title("Choose your key or passphrase file")
            .pick_file(),
        "davPassword" => dialog
            .set_title("Choose a WebDAV app password file")
            .pick_file(),
        "writeKey" => dialog
            .set_title("Save your private unlock key")
            .set_file_name("Daymark key.txt")
            .save_file(),
        "writeRecovery" => dialog
            .set_title("Save the recovery key separately")
            .set_file_name("Daymark recovery.txt")
            .save_file(),
        "diagnostic" => dialog.set_file_name("Daymark health.json").save_file(),
        "saveResource" => dialog.set_file_name("Daymark attachment").save_file(),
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

/// Only the validated stored URL crosses the platform boundary. Never run a shell.
pub(super) fn open_link(url: &str) -> daymark_core::Result<()> {
    #[cfg(target_os = "macos")]
    let command = (std::path::PathBuf::from("/usr/bin/open"), "--");
    #[cfg(windows)]
    let command = (
        std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("host_unavailable")?)
            .join("System32/rundll32.exe"),
        "url.dll,FileProtocolHandler",
    );
    #[cfg(not(any(windows, target_os = "macos")))]
    let command = (std::path::PathBuf::from("/usr/bin/xdg-open"), "");
    let mut launch = std::process::Command::new(command.0);
    if !command.1.is_empty() {
        launch.arg(command.1);
    }
    if launch.arg(url).status().is_ok_and(|s| s.success()) {
        Ok(())
    } else {
        Err("host_unavailable")
    }
}
