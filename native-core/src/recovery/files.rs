//! Private same-volume staging and single-file publication primitives.

use crate::Result;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, ErrorKind};
use std::path::Path;
use tempfile::{Builder, TempPath};

/// Distinguish a full volume from an inaccessible or missing destination.
pub(super) fn io_error(error: io::Error) -> &'static str {
    match error.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => "insufficient_space",
        ErrorKind::AlreadyExists => "destination_exists",
        _ => "recovery_io",
    }
}

/// Require a named output and use the same parent for staging and publication.
pub(super) fn parent(path: &Path) -> Result<&Path> {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or("unsafe_path")
}

/// Refuse any existing file or link, including dangling links. Publication rechecks atomically.
pub(super) fn unused(path: &Path, extension: &str) -> Result<()> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err("unsafe_path");
    }
    match path.symlink_metadata() {
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(io_error(err)),
        Ok(_) => Err("destination_exists"),
    }
}

/// Opening a leftover stage via the picker is never a valid recovery operation.
pub(super) fn stage(folder: &Path) -> Result<TempPath> {
    // macOS /var is normally a symlink. Never weaken SQLite NOFOLLOW on the file itself.
    let folder = folder.canonicalize().map_err(io_error)?;
    let file = Builder::new()
        .prefix(".daymark-stage-")
        .suffix(".part")
        .tempfile_in(folder)
        .map_err(io_error)?;
    Ok(file.into_temp_path())
}

/// Stream the entire closed file. No memory allocation proportional to resource size.
pub(super) fn digest(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path).map_err(io_error)?, &mut hash).map_err(io_error)?;
    Ok(format!("{:x}", hash.finalize()))
}

/// Flush contents before changing any name, including on Windows where read handles cannot flush.
pub(super) fn sync(path: &Path) -> Result<()> {
    File::options()
        .write(true)
        .open(path)
        .and_then(|f| f.sync_all())
        .map_err(io_error)
}

/// Persist the directory entry where directory fsync is available.
pub(super) fn sync_parent(path: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(parent(path)?)
        .and_then(|dir| dir.sync_all())
        .map_err(io_error)?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Publish only under a new name, never clobbering another verified file.
pub(super) fn publish(file: TempPath, destination: &Path) -> Result<()> {
    sync(&file)?;
    file.persist_noclobber(destination)
        .map_err(|e| io_error(e.error))?;
    sync_parent(destination)
}

/// Replace only a verified target while its physical lease is still open.
pub(super) fn replace_image(file: TempPath, destination: &Path) -> Result<()> {
    // keep() clears FILE_ATTRIBUTE_TEMPORARY. Unlike TempPath::persist, Rust's rename
    // can use FileRenameInfoEx on Windows when MoveFileExW rejects an open destination.
    let stage = file.keep().map_err(|_| "publish_failed")?;
    if std::fs::rename(&stage, destination).is_err() {
        // keep() transferred cleanup responsibility. Never unlink the destination to retry.
        let _ = std::fs::remove_file(stage);
        return Err("publish_failed");
    }
    sync_parent(destination)
}

/// A filesystem refusing replacement must leave the target intact and discard only the stage.
#[test]
fn rejected_rename_keeps_the_destination() {
    let folder = tempfile::tempdir().unwrap();
    let target = folder.path().join("occupied.daymark");
    std::fs::create_dir(&target).unwrap();
    let marker = target.join("marker");
    std::fs::write(&marker, b"protected").unwrap();
    let file = stage(folder.path()).unwrap();
    let private = file.to_path_buf();
    assert_eq!(replace_image(file, &target), Err("publish_failed"));
    assert_eq!(std::fs::read(marker).unwrap(), b"protected");
    assert!(!private.exists());
}
