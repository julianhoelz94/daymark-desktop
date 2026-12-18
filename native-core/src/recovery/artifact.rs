//! A single offline envelope binds the snapshot time to one closed SQLite image.

use super::files::{digest, io_error, stage, sync};
use super::inventory::Inventory;
pub(super) use crate::storage::open_db as open;
use crate::{Result, storage::LockedFile};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tempfile::TempPath;

/// Fixed magic, version, then 8-byte big endian epoch milliseconds and 32-byte checksum.
const MAGIC: &[u8; 16] = b"DAYMARK/BACKUP1\n";

/// Compute the integrity check over all non-checksum bytes of the envelope.
fn checksum(time: u64, sqlite: &Path) -> Result<[u8; 32]> {
    let mut hash = Sha256::new();
    hash.update(MAGIC);
    hash.update(time.to_be_bytes());
    io::copy(&mut File::open(sqlite).map_err(io_error)?, &mut hash).map_err(io_error)?;
    Ok(hash.finalize().into())
}

/// Write only to an unpublished stage. Callers must still reopen and verify before publishing.
pub(super) fn pack(sqlite: &Path, envelope: &Path) -> Result<()> {
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "backup_failed")?
        .as_millis() as u64;
    let mut file = File::options()
        .write(true)
        .open(envelope)
        .map_err(io_error)?;
    file.write_all(MAGIC).map_err(io_error)?;
    file.write_all(&time.to_be_bytes()).map_err(io_error)?;
    file.write_all(&checksum(time, sqlite)?).map_err(io_error)?;
    io::copy(&mut File::open(sqlite).map_err(io_error)?, &mut file).map_err(io_error)?;
    file.sync_all().map_err(io_error)
}

/// Read an exact header field or stop before treating any payload as SQLite.
fn field<const N: usize>(file: &mut File) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    file.read_exact(&mut bytes).map_err(|_| "invalid_backup")?;
    Ok(bytes)
}

/// Extract into a fresh private file. Reject truncation, corruption and unknown versions.
pub(super) fn unpack(source: &Path, folder: &Path) -> Result<Candidate> {
    if !source.is_file() {
        return Err("invalid_backup");
    }
    let mut file = File::open(source).map_err(io_error)?;
    if field::<16>(&mut file)? != *MAGIC {
        return Err("invalid_backup");
    }
    let time = u64::from_be_bytes(field(&mut file)?);
    let expected = field::<32>(&mut file)?;
    let path = extract(&mut file, folder)?;
    if time > 8_640_000_000_000_000 || checksum(time, &path)? != expected {
        return Err("invalid_backup");
    }
    let header = field::<100>(&mut File::open(&path).map_err(io_error)?)?;
    if &header[..16] != b"SQLite format 3\0" || header[18..20] != [1, 1] {
        return Err("invalid_backup");
    }
    let token = format!("{:x}", sha2::digest::Output::<Sha256>::from(expected));
    Candidate::verify(path, Some(time), token)
}

/// Actually allocate and flush the candidate on the target volume before offering replacement.
fn extract(source: &mut File, folder: &Path) -> Result<TempPath> {
    let path = stage(folder)?;
    let mut file = File::options().write(true).open(&path).map_err(io_error)?;
    io::copy(source, &mut file).map_err(io_error)?;
    file.sync_all().map_err(io_error)?;
    Ok(path)
}

/// Work only on private images. Never open a chosen restore source for writes.
pub(super) struct Candidate {
    /// Isolated SQLite payload rechecked after each transformation.
    pub path: TempPath,
    /// Fingerprint of the selected source or newly transformed SQLite artifact.
    pub token: String,
    /// Snapshot timestamp, absent for plain repository files.
    time: Option<u64>,
    /// Independently verified portable data.
    pub inventory: Inventory,
}

impl Candidate {
    /// Verify the selected bytes, keeping a physical lock for plain SQLite inputs.
    pub fn load(source: &Path, folder: &Path) -> Result<Self> {
        if source
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("daymark-backup"))
        {
            return unpack(source, folder);
        }
        let lock = LockedFile::open(source)?;
        let path = extract(&mut File::open(lock.path()).map_err(io_error)?, folder)?;
        lock.check()?;
        let token = digest(&path)?;
        Self::verify(path, None, token)
    }

    /// Check the exact preview token again when saving, reading or confirming replacement.
    pub fn checked(source: &Path, folder: &Path, expected: &str) -> Result<Self> {
        let candidate = Self::load(source, folder)?;
        if candidate.token != expected {
            return Err("source_changed");
        }
        Ok(candidate)
    }

    /// Read the isolated candidate through a new query-only handle.
    pub fn verify(path: TempPath, time: Option<u64>, token: String) -> Result<Self> {
        let inventory = Inventory::read(&open(&path, false)?)?;
        Ok(Self {
            path,
            time,
            token,
            inventory,
        })
    }

    /// Close all mutation handles before calling. Confirm the full result against expected rows.
    pub fn finish(self) -> Result<Self> {
        sync(&self.path)?;
        let token = digest(&self.path)?;
        let checked = Self::verify(self.path, None, token)?;
        if self.inventory != checked.inventory {
            return Err("invalid_backup");
        }
        Ok(checked)
    }

    /// Build a preview with the user's chosen location, never the temporary staging path.
    pub fn describe(&self, location: &Path) -> serde_json::Value {
        self.inventory.describe(location, self.time, &self.token)
    }
}
