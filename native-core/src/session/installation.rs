//! An opaque per-installation key for local reminder delivery and authorship.
use super::{Owner, Sessions};
use crate::{Result, meetings::device};
use std::{fs, io::Write, path::Path};
use tempfile::NamedTempFile;
use uuid::Uuid;

/// Create the UUID beside the profile directories. Concurrent first opens share one winner.
fn configured(path: &Path) -> Result<String> {
    let folder = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let file = folder.join("daymark-device-id");
    if !file.exists() {
        fs::create_dir_all(folder).map_err(|_| "storage_error")?;
        let mut stage = NamedTempFile::new_in(folder).map_err(|_| "storage_error")?;
        stage
            .write_all(Uuid::new_v4().to_string().as_bytes())
            .map_err(|_| "storage_error")?;
        stage.as_file().sync_all().map_err(|_| "storage_error")?;
        if let Err(error) = stage.persist_noclobber(&file)
            && error.error.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err("storage_error");
        }
    }
    let metadata = file.symlink_metadata().map_err(|_| "storage_error")?;
    if !metadata.is_file() || metadata.len() != 36 {
        return Err("storage_error");
    }
    let id = fs::read_to_string(file).map_err(|_| "storage_error")?;
    if !crate::storage::valid_id(&id) {
        return Err("storage_error");
    }
    Ok(id)
}

impl Sessions {
    /// Keep a profile identity outside repository backups. Read-only inspection has no side effects.
    pub(super) fn identify(&mut self, owner: &mut Owner) -> Result<()> {
        if owner.writable() {
            if self.device.is_none() {
                self.device = Some(match &self.tabs.folder {
                    Some(folder) => configured(folder)?,
                    None => Uuid::new_v4().to_string(),
                });
            }
            device::ensure(owner.connection(true)?, self.device.as_deref())?;
        }
        Ok(())
    }
}

#[test]
fn shared_identity_is_stable_and_never_replaces_invalid_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("drafts");
    let file = dir.path().join("daymark-device-id");
    let identity = configured(&path).unwrap();
    assert_eq!(configured(&path).unwrap(), identity);
    assert_eq!(Uuid::parse_str(&identity).unwrap().get_version_num(), 4);
    for invalid in [
        "partial",
        "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        "00000000-0000-0000-0000-000000000000",
        "not-a-key-00000000000000000000000000",
    ] {
        fs::write(&file, invalid).unwrap();
        assert_eq!(configured(&path), Err("storage_error"));
        assert_eq!(fs::read_to_string(&file).unwrap(), invalid);
    }
    assert_eq!(
        configured(&file.join("nested/drafts")),
        Err("storage_error")
    );
}
