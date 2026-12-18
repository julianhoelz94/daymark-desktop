//! Recover a single Daymark rollback journal on an isolated copy, never on the source.

use super::{LockedFile, check_destination, open_db, verify};
use crate::Result;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use tempfile::Builder;

/// Byte sequence marking a synced sector header or a super-journal reference.
const MAGIC: [u8; 8] = [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7];

/// Preserve the complete filename including its extension.
fn journal(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push("-journal");
    name.into()
}

/// Do not expose paths or storage implementation details to a renderer.
fn failure(_: io::Error) -> &'static str {
    "storage_error"
}

/// Hash an entire regular file, including bytes beyond SQLite's page count.
fn digest(path: &Path) -> Result<[u8; 32]> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path).map_err(failure)?, &mut hash).map_err(failure)?;
    Ok(hash.finalize().into())
}

/// Copy bytes into a fresh private file and compare the result before use.
fn stage(source: &Path, target: &Path) -> Result<[u8; 32]> {
    if !source.symlink_metadata().map_err(failure)?.is_file() {
        return Err("interrupted");
    }
    let mut from = File::open(source).map_err(failure)?;
    let mut to = File::options()
        .write(true)
        .truncate(true)
        .open(target)
        .map_err(failure)?;
    io::copy(&mut from, &mut to).map_err(failure)?;
    let fingerprint = digest(target)?;
    if digest(source)? != fingerprint {
        return Err("identity_changed");
    }
    Ok(fingerprint)
}

/// Read one exact binary field. An incomplete rollback record is not a valid recovery source.
fn field<const N: usize>(file: &mut File) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    file.read_exact(&mut bytes).map_err(|_| "interrupted")?;
    Ok(bytes)
}

/// Decode SQLite's big-endian integers.
fn number(file: &mut File) -> Result<u32> {
    Ok(u32::from_be_bytes(field(file)?))
}

/// Check each synced rollback page before SQLite's best-effort recovery can skip a torn frame.
fn frames(file: &mut File, count: u32, seed: u32, pages: u32, size: u32) -> Result<()> {
    let mut page = vec![0; size as usize];
    for _ in 0..count {
        let id = number(file)?;
        if id == 0 || id > pages {
            return Err("interrupted");
        }
        file.read_exact(&mut page).map_err(|_| "interrupted")?;
        // SQLite adds one byte every 200 bytes, starting 200 bytes from the end.
        let sum = page
            .iter()
            .rev()
            .skip(199)
            .step_by(200)
            .fold(seed, |value, &byte| value.wrapping_add(u32::from(byte)));
        if number(file)? != sum {
            return Err("interrupted");
        }
    }
    Ok(())
}

/// Verify synced sectors. A zero header after a synced sector has no flushed database pages.
fn validate(sidecar: &Path, length: u64) -> Result<()> {
    let mut file = File::open(sidecar).map_err(failure)?;
    let end = file.metadata().map_err(failure)?.len();
    if end < 512 {
        return Err("interrupted");
    }
    file.seek(SeekFrom::End(-8)).map_err(failure)?;
    // No attached databases are supported. Refuse external super-journal references.
    if field::<8>(&mut file)? == MAGIC {
        return Err("interrupted");
    }
    let mut offset = 0;
    while offset < end {
        file.seek(SeekFrom::Start(offset)).map_err(failure)?;
        let magic = field::<8>(&mut file)?;
        if offset > 0 && magic == [0; 8] {
            break;
        }
        if magic != MAGIC {
            return Err("interrupted");
        }
        let count = number(&mut file)?;
        let seed = number(&mut file)?;
        let pages = number(&mut file)?;
        let sector = u64::from(number(&mut file)?);
        let size = number(&mut file)?;
        if !valid_sizes(sector, size) || u64::from(size) * u64::from(pages) > length {
            return Err("interrupted");
        }
        file.seek(SeekFrom::Start(offset + sector))
            .map_err(failure)?;
        frames(&mut file, count, seed, pages, size)?;
        offset = file
            .stream_position()
            .map_err(failure)?
            .next_multiple_of(sector);
    }
    Ok(())
}

/// Bounds from SQLite's rollback journal format, checked before allocating any page.
fn valid_sizes(sector: u64, size: u32) -> bool {
    (32..=65536).contains(&sector)
        && sector.is_power_of_two()
        && (512..=65536).contains(&size)
        && size.is_power_of_two()
}

/// Ask SQLite to roll back the private pair and then reopen its closed result read-only.
fn rollback(path: &Path) -> Result<()> {
    let sidecar = journal(path);
    validate(&sidecar, path.metadata().map_err(failure)?.len())?;
    verify(&open_db(path, true)?)?;
    if sidecar.try_exists().map_err(failure)? {
        return Err("interrupted");
    }
    verify(&open_db(path, false)?)
}

/// Recover a confirmed interrupted repository to a new name, retaining the original IDs.
///
/// # Errors
/// Refuses locked, ambiguous, changing or incomplete sets and never overwrites an existing file.
pub fn recover_copy(source: &Path, destination: &Path) -> Result<()> {
    check_destination(destination)?;
    if destination.try_exists().map_err(failure)? {
        return Err("already_exists");
    }
    let original = LockedFile::acquire(source)?;
    if !original.unique()? {
        return Err("interrupted");
    }
    let folder = destination.parent().ok_or("invalid_path")?;
    let private = Builder::new()
        .prefix(".daymark-stage-")
        .tempdir_in(folder)
        .map_err(failure)?;
    // SQLite NOFOLLOW rejects implicit parent links such as macOS /var.
    let directory = private.path().canonicalize().map_err(failure)?;
    let candidate = Builder::new()
        .suffix(".part")
        .tempfile_in(&directory)
        .map_err(failure)?
        .into_temp_path();
    let sidecar = journal(original.path());
    File::create_new(journal(&candidate)).map_err(failure)?;
    let before = stage(original.path(), &candidate)?;
    let log = stage(&sidecar, &journal(&candidate))?;
    rollback(&candidate)?;
    original.check_source()?;
    if digest(original.path())? != before || digest(&sidecar)? != log {
        return Err("identity_changed");
    }
    File::options()
        .write(true)
        .open(&candidate)
        .and_then(|f| f.sync_all())
        .map_err(failure)?;
    check_destination(destination)?;
    candidate
        .persist_noclobber(destination)
        .map_err(|e| failure(e.error))?;
    #[cfg(unix)]
    File::open(folder)
        .and_then(|f| f.sync_all())
        .map_err(failure)?;
    Ok(())
}
