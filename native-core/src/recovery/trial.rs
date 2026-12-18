//! Transform only the independently detached, verified working candidate for a trial.

use super::{Candidate, Inventory, detach, open, parent, publish, unused};
use crate::{DbResult, Result, storage};
use rusqlite::{Connection, Transaction};
use std::path::Path;

/// Bind a proposed trial to all reviewed rows, including no-op receipts.
pub(crate) fn trial_token(db: &Connection) -> Result<String> {
    Ok(Inventory::read(db)?.token())
}

/// Reopen the published safety backup before running the single fixture transaction.
/// Leave the backup and original untouched on every subsequent failure.
pub(crate) fn trial_copy(
    backup: &Path,
    token: &str,
    expected: &str,
    destination: &Path,
    append: impl FnOnce(&Transaction<'_>) -> Result<()>,
    register: impl FnOnce(&str, &str) -> Result<()>,
) -> Result<(String, String)> {
    unused(destination, "daymark")?;
    storage::check_destination(destination)?;
    let mut candidate = Candidate::checked(backup, parent(destination)?, token)?;
    if candidate.inventory.token() != expected {
        return Err("target_changed");
    }
    detach(&mut candidate)?;
    let mut db = open(&candidate.path, true)?;
    let tx = db.transaction().db()?;
    append(&tx)?;
    candidate.inventory = Inventory::read(&tx)?;
    tx.commit().db()?;
    drop(db);
    let finished = candidate.finish()?;
    storage::check_destination(destination)?;
    register(&finished.inventory.repository, &finished.inventory.history)?;
    publish(finished.path, destination)?;
    Ok((finished.inventory.repository, finished.inventory.history))
}
