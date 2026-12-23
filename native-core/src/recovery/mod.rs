//! Verified backups and offline restoration. All paths come from the native host.

mod artifact;
mod files;
mod inventory;
pub(crate) mod point;
mod protect;
mod trial;

pub(crate) use protect::upgrade_protected;
pub use protect::{compare, replace, upgrade};
pub(crate) use trial::{trial_copy, trial_token};

use crate::{DbResult, Result, meetings, storage};
use artifact::{Candidate, open, pack, unpack};
use files::{parent, publish, stage, unused};
use inventory::Inventory;
use rusqlite::{
    Connection, ErrorCode,
    backup::{Backup, StepResult},
};
use serde_json::{Value, json};
use std::path::Path;
use uuid::Uuid;

/// Pin a committed read transaction for both inventory and SQLite's online backup API.
fn capture(db: &mut Connection, path: &Path) -> Result<Inventory> {
    let source = db.transaction().db()?;
    let inventory = Inventory::read(&source)?;
    let mut copy = open(path, true)?;
    let backup = Backup::new(&source, &mut copy).db()?;
    match backup.step(-1) {
        Ok(StepResult::Done) => Ok(inventory),
        Err(error) if error.sqlite_error_code() == Some(ErrorCode::DiskFull) => {
            Err("insufficient_space")
        }
        _ => Err("backup_failed"),
    }
}

/// Publish a single portable backup only after independently reopening its exact contents.
///
/// # Errors
/// Rejects an existing name, failed copy, insufficient storage or any verification mismatch.
pub fn snapshot(db: &mut Connection, destination: &Path) -> Result<Value> {
    unused(destination, "daymark-backup")?;
    let folder = parent(destination)?;
    let sqlite = stage(folder)?;
    let original = capture(db, &sqlite)?;
    let envelope = stage(folder)?;
    pack(&sqlite, &envelope)?;
    drop(sqlite);
    let restored = unpack(&envelope, folder)?;
    if original != restored.inventory {
        return Err("invalid_backup");
    }
    publish(envelope, destination)?;
    Ok(restored.describe(destination))
}

/// Inspect an envelope or closed repository on an isolated read-only connection.
///
/// # Errors
/// Returns a safe code for a busy, unsupported, corrupt or inaccessible source.
pub fn preview(source: &Path) -> Result<Value> {
    Ok(Candidate::load(source, &std::env::temp_dir())?.describe(source))
}

/// Read the selected revision with no mutation, delivery or reminder command path.
///
/// # Errors
/// Rechecks the preview token before projecting records. Refuses a swapped or damaged file.
pub fn preview_records(source: &Path, token: &str) -> Result<Value> {
    let candidate = Candidate::checked(source, &std::env::temp_dir(), token)?;
    read_candidate(&candidate)
}

/// Run the window's complete read against an isolated file without granting edit authority.
fn read_candidate(candidate: &Candidate) -> Result<Value> {
    let mut db = open(&candidate.path, false)?;
    meetings::execute(&mut db, json!({"version":1,"kind":"read"}))
}

/// Change both IDs in one transaction. Cascading history references preserve unsent edits.
fn detach(candidate: &mut Candidate) -> Result<()> {
    let mut db = open(&candidate.path, true)?;
    rebind(&mut db, &mut candidate.inventory)
}

/// Use the same disconnected identity pair for an on-disk stage or an in-memory encrypted stage.
fn rebind(db: &mut Connection, inventory: &mut Inventory) -> Result<()> {
    let tx = db.transaction().db()?;
    if !storage::supports_writer(&tx)? {
        return Err("incompatible_writer");
    }
    let repository = Uuid::new_v4().to_string();
    let history = Uuid::new_v4().to_string();
    inventory.rebind(&tx, &repository, &history)?;
    // A held proposal can contain the only copy of the peer's edit. Retire command retries
    // while keeping those proposals and the later decisions that close their reviews.
    tx.execute(
        "DELETE FROM mutation_receipt WHERE request->>'kind' IS NOT 'reconcile.v1'",
        [],
    )
    .db()?;
    tx.execute(
        "UPDATE mutation_receipt SET result=json_set(result,'$.repositoryId',?1)",
        [&repository],
    )
    .db()?;
    tx.execute(
        "UPDATE repository SET repository_id=?1, history_id=?2",
        (&repository, &history),
    )
    .db()?;
    tx.commit().db()
}

/// Save an independent offline baseline at an unused path and retain every record link.
///
/// # Errors
/// Rejects a stale preview, unsupported writer, existing path or incomplete transformation.
pub fn independent_copy(source: &Path, token: &str, destination: &Path) -> Result<Value> {
    unused(destination, "daymark")?;
    storage::check_destination(destination)?;
    let mut candidate = Candidate::checked(source, parent(destination)?, token)?;
    detach(&mut candidate)?;
    let finished = candidate.finish()?;
    let result = finished.describe(destination);
    storage::check_destination(destination)?;
    publish(finished.path, destination)?;
    Ok(result)
}
