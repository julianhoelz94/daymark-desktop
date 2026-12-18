//! Local and removable destinations. Verify closed bytes before reporting or retiring a version.

use super::catalog::{Destination, Source, Version};
use crate::{Result, recovery};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// A disconnected drive or lost enrollment marker needs reconnection.
const OFFLINE: &str = "destination_unavailable";

/// Keep disk exhaustion separate from unavailable media and collisions.
fn failure(error: io::Error) -> &'static str {
    match error.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => "insufficient_space",
        ErrorKind::AlreadyExists => "destination_exists",
        _ => OFFLINE,
    }
}

/// Flush directory entries after publishing or removing a file where available.
pub(super) fn sync_folder(folder: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(folder)
        .and_then(|dir| dir.sync_all())
        .map_err(failure)?;
    #[cfg(not(unix))]
    let _ = folder;
    Ok(())
}

/// Reject aliases and foreign files on the destination volume.
fn regular(path: &Path) -> Result<()> {
    if !path.symlink_metadata().map_err(failure)?.is_file() {
        return Err("unsafe_path");
    }
    Ok(())
}

/// Stream the complete backup bytes, including magic, time and envelope checksum.
fn digest(file: &Path) -> Result<String> {
    regular(file)?;
    let mut hash = Sha256::new();
    io::copy(&mut File::open(file).map_err(failure)?, &mut hash).map_err(failure)?;
    Ok(format!("{:x}", hash.finalize()))
}

/// A different drive can appear at the same path. Never create markers during retry.
fn marker(folder: &Path, id: &str) -> PathBuf {
    folder.join(format!(".daymark-destination-{id}"))
}

/// Enroll only on explicit selection or initial private local setup.
pub(super) fn mark(folder: &Path, id: &str) -> Result<()> {
    let mut file = File::create_new(marker(folder, id)).map_err(failure)?;
    file.write_all(id.as_bytes()).map_err(failure)?;
    file.sync_all().map_err(failure)?;
    sync_folder(folder)
}

/// Verify the selected directory and its unique enrollment marker before mutating it.
pub(super) fn connected(destination: &Destination) -> Result<()> {
    let folder = &destination.folder;
    let marker = marker(folder, &destination.id);
    regular(&marker)?;
    if folder.canonicalize().map_err(failure)? != *folder
        || marker.metadata().map_err(failure)?.len() != 36
        || fs::read(&marker).map_err(failure)? != destination.id.as_bytes()
    {
        return Err(OFFLINE);
    }
    Ok(())
}

/// Private queue location. An immutable captured version can serve several destinations.
fn queued(root: &Path, id: &str) -> PathBuf {
    root.join(format!("pending-{id}.daymark-backup"))
}

/// Resolve only catalog-owned filenames. Never scan folders for candidate deletions.
pub(super) fn path(destination: &Destination, item: &Version) -> PathBuf {
    destination.folder.join(format!(
        "Daymark-{}-{}-{}.daymark-backup",
        item.source.time, destination.id, item.id
    ))
}

/// Take one verified backup for all due destinations at a named committed revision.
pub(super) fn capture(
    db: &mut Connection,
    root: &Path,
    source: &Source,
    manual: bool,
) -> Result<Version> {
    let id = Uuid::new_v4().to_string();
    let file = queued(root, &id);
    let summary = recovery::snapshot(db, &file)?;
    let hash = digest(&file)?;
    if summary["revision"] != source.revision
        || recovery::preview(&file)?["token"] != summary["token"]
        || digest(&file)? != hash
    {
        return Err("target_changed");
    }
    Ok(Version {
        id,
        source: source.clone(),
        digest: hash,
        manual,
        pinned: false,
    })
}

/// Copy and check bytes privately on the selected volume before publishing a final name.
fn publish(root: &Path, target: &Destination, item: &Version) -> Result<()> {
    let mut staged = tempfile::Builder::new()
        .prefix(".daymark-stage-")
        .suffix(".part")
        .tempfile_in(&target.folder)
        .map_err(failure)?;
    let mut input = File::open(queued(root, &item.id)).map_err(failure)?;
    io::copy(&mut input, staged.as_file_mut()).map_err(failure)?;
    staged.as_file().sync_all().map_err(failure)?;
    if digest(staged.path())? != item.digest {
        return Err("invalid_backup");
    }
    connected(target)?;
    staged
        .persist_noclobber(path(target, item))
        .map_err(|e| failure(e.error))?;
    sync_folder(&target.folder)
}

/// Check the actual stored version, including every resource and any changes during verification.
pub(super) fn verify(target: &Destination, item: &Version) -> Result<()> {
    let file = path(target, item);
    verify_stable(&file, item, recovery::preview)
}

/// Recheck the file fingerprint after independent inspection to catch a changed destination.
fn verify_stable(
    file: &Path,
    item: &Version,
    inspect: impl FnOnce(&Path) -> Result<serde_json::Value>,
) -> Result<()> {
    if digest(file)? != item.digest
        || inspect(file)?["revision"] != item.source.revision
        || digest(file)? != item.digest
    {
        return Err("invalid_backup");
    }
    Ok(())
}

/// Inject an intervening change at the exact verification boundary.
#[cfg(test)]
#[test]
fn altered_bytes_during_inspection_never_count_as_a_success() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("test.daymark-backup");
    fs::write(&file, b"initial").unwrap();
    let source = Source {
        change: String::new(),
        revision: 1,
        time: 0,
        month: String::new(),
    };
    let item = Version {
        id: Uuid::new_v4().to_string(),
        source,
        digest: digest(&file).unwrap(),
        manual: false,
        pinned: false,
    };
    let result = verify_stable(&file, &item, |path| {
        fs::write(path, b"altered").unwrap();
        Ok(serde_json::json!({"revision":1}))
    });
    assert_eq!(result, Err("invalid_backup"));
    assert_eq!(
        failure(io::Error::from(ErrorKind::StorageFull)),
        "insufficient_space"
    );
    assert_eq!(
        failure(io::Error::from(ErrorKind::AlreadyExists)),
        "destination_exists"
    );
}

/// A crash after publication reuses the already stored exact version instead of copying twice.
pub(super) fn deliver(root: &Path, target: &Destination, item: &Version) -> Result<()> {
    connected(target)?;
    if !path(target, item).try_exists().map_err(failure)? {
        publish(root, target, item)?;
    }
    verify(target, item)
}

/// Never retire an altered file, an unregistered copy or a version on the wrong drive.
pub(super) fn retire(target: &Destination, item: &Version) -> Result<()> {
    connected(target)?;
    let file = path(target, item);
    if file.try_exists().map_err(failure)? {
        if digest(&file)? != item.digest {
            return Err("invalid_backup");
        }
        fs::remove_file(file).map_err(failure)?;
        sync_folder(&target.folder)?;
    }
    Ok(())
}

/// Discard an acknowledged private stage only if it still contains the original bytes.
pub(super) fn release(root: &Path, item: &Version) {
    let file = queued(root, &item.id);
    if digest(&file).is_ok_and(|value| value == item.digest) {
        let _ = fs::remove_file(file);
    }
}
