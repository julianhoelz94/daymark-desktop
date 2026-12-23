//! Protection, comparison and publication under the current owner's physical lease.

use super::artifact::{Candidate, open};
use super::files::{digest, io_error, parent, publish, replace_image, stage};
use super::inventory::Inventory;
use super::snapshot;
use crate::{
    Result,
    storage::{self, LockedFile, Owner},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::Path;

/// Replacement is for one lineage. A foreign file can only become an independent copy.
fn compatible(source: &Candidate, current: &Inventory) -> Result<()> {
    if source.inventory.repository != current.repository
        || source.inventory.history != current.history
    {
        return Err("different_repository");
    }
    if !storage::supports_writer(&open(&source.path, false)?)? {
        return Err("incompatible_writer");
    }
    Ok(())
}

/// Compare every stable key on a staged copy, including changes hidden by equal row counts.
///
/// # Errors
/// Rejects a source swap, different lineage, unsuitable volume or any unreadable content.
pub fn compare(db: &Connection, source: &Path, token: &str) -> Result<Value> {
    let path = Path::new(db.path().ok_or("unsafe_path")?);
    let incoming = Candidate::checked(source, parent(path)?, token)?;
    let current = Inventory::read(db)?;
    compatible(&incoming, &current)?;
    let mut report = incoming.describe(source);
    report["current"] = current.describe(path, None, &current.token());
    report["differences"] = incoming.inventory.differences(&current);
    Ok(report)
}

/// A checked safety copy and the live OS lease needed to authorize one atomic rename.
struct Protection {
    /// Validate the original name and hold the physical lease until publication finishes.
    file: LockedFile,
    /// Closed original digest just before validation against the reviewed record set.
    before: String,
    /// Whole-file backup digest including its stored checksum.
    pin: String,
    /// Public preview of the verified safety copy.
    report: Value,
}

/// Check the backup independently at its published name before authorizing any transformation.
fn protect(
    mut owner: Owner,
    backup: &Path,
    current: &Inventory,
) -> Result<(Protection, Candidate)> {
    if owner.protected() {
        return Err("protected_operation");
    }
    let report = snapshot(owner.connection(false)?, backup)?;
    let file = owner.into_lock()?;
    if !file.allows_write() || !file.unique()? {
        return Err("unsafe_path");
    }
    let token = report["token"].as_str().ok_or("backup_failed")?;
    let before = digest(file.path())?;
    let pin = digest(backup)?;
    let copy = Candidate::checked(backup, parent(file.path())?, token)?;
    if &copy.inventory != current || Inventory::read(&open(file.path(), false)?)? != *current {
        return Err("target_changed");
    }
    Ok((
        Protection {
            file,
            before,
            pin,
            report,
        },
        copy,
    ))
}

/// Write expected physical digests beside the pin, before touching the only live name.
fn record(path: &Path, before: &str, after: &str, backup: &str) -> Result<()> {
    let log = stage(parent(path)?)?;
    let data = json!({"version":1,"before":before,"after":after,"backup":backup});
    std::fs::write(&log, data.to_string()).map_err(io_error)?;
    publish(log, &path.with_added_extension("recovery.json"))
}

/// A same-volume atomic rename is the only mutation of the original path.
fn install(protection: Protection, candidate: Candidate, backup: &Path) -> Result<Value> {
    let Protection {
        file,
        before,
        pin,
        report,
    } = protection;
    let finished = candidate.finish()?;
    let mut result = finished.describe(file.path());
    result["backup"] = report;
    record(backup, &before, &finished.token, &pin)?;
    if digest(file.path())? != before
        || digest(backup)? != pin
        || digest(&finished.path)? != finished.token
        || !file.unique()?
    {
        return Err("target_changed");
    }
    file.check()?;
    replace_image(finished.path, file.path())?;
    Ok(result)
}

/// Replace only the explicitly compared revision. The host must reacquire ownership afterwards.
///
/// # Errors
/// Refuses read-only owners, unexpected edits, stale input, unverified protection or failed publish.
pub fn replace(
    mut owner: Owner,
    source: &Path,
    token: &str,
    target_token: &str,
    backup: &Path,
) -> Result<Value> {
    let current = Inventory::read(owner.connection(true)?)?;
    if current.token() != target_token {
        return Err("target_changed");
    }
    let incoming = Candidate::checked(source, parent(owner.path())?, token)?;
    compatible(&incoming, &current)?;
    let (protection, _) = protect(owner, backup, &current)?;
    install(protection, incoming, backup)
}

/// Upgrade only an authorized older repository, using a fresh verified safety copy as input.
///
/// # Errors
/// Refuses unsupported writers, failed protection, unreadable migrations and publication errors.
pub fn upgrade(mut owner: Owner, backup: &Path) -> Result<Value> {
    if !owner.can_upgrade() {
        return Err("upgrade_unavailable");
    }
    let current = Inventory::read(owner.connection(false)?)?;
    let (protection, mut candidate) = protect(owner, backup, &current)?;
    storage::upgrade(&mut open(&candidate.path, true)?)?;
    candidate.inventory.version = storage::LATEST;
    // Schema and inventory checks alone cannot detect limits in the new workspace projection.
    super::read_candidate(&candidate).map_err(|_| "upgrade_read_failed")?;
    install(protection, candidate, backup)
}

/// Preserve the complete prior ciphertext before migrating a private SQLite image.
/// Compare the full logical inventory and exercise the new projection before replacing the source.
pub(crate) fn upgrade_protected(owner: &mut Owner, backup: &Path) -> Result<()> {
    if !owner.protected() || !owner.can_upgrade() {
        return Err("upgrade_unavailable");
    }
    let mut before = Inventory::read(owner.connection(false)?)?;
    let pin = owner.pin_protected(backup)?;
    let mut db = storage::private_copy(&owner.bytes()?)?;
    storage::upgrade(&mut db)?;
    before.version = storage::LATEST;
    if before != Inventory::read(&db)? {
        return Err("invalid_backup");
    }
    crate::meetings::execute(&mut db, json!({"version":1,"kind":"read"}))
        .map_err(|_| "upgrade_read_failed")?;
    owner.install_upgrade(db, &pin)
}
