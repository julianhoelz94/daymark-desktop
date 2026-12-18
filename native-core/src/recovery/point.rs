//! Reconstruct one historical head in isolation. Never replay against the active file.

use super::{
    Candidate, Inventory, capture, detach, open, parent, publish, read_candidate, stage, unused,
};
use crate::{DbResult, Result, meetings::timeline, storage};
use rusqlite::{Connection, OptionalExtension, Transaction};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// A proposed historical state contains no renderer-supplied path or row content.
pub(crate) enum Source {
    /// Walk back complete groups from an online snapshot of this exact head.
    History(i64),
    /// Restore a complete, verified baseline without guessing across a gap.
    Snapshot(PathBuf, String),
}

/// Match the published pre-batch backup to the exact in-memory state before any write.
pub(crate) fn confirm_pin(path: &Path, token: &str, expected: &str) -> Result<()> {
    let candidate = Candidate::checked(path, parent(path)?, token)?;
    if candidate.inventory.token() != expected {
        return Err("target_changed");
    }
    read_candidate(&candidate)?;
    Ok(())
}

/// Reverse one committed change, then remove its now-disconnected history and retry authority.
fn step(tx: &Transaction<'_>, revision: i64) -> Result<()> {
    let id: String = tx
        .query_row(
            "SELECT change_id FROM revision WHERE revision=?",
            [revision],
            |r| r.get(0),
        )
        .db()?;
    timeline::capture(tx)?;
    timeline::reverse_group(tx, revision)?;
    for sql in [
        "DELETE FROM mutation_receipt WHERE result_revision=?1",
        "DELETE FROM timeline_delta WHERE revision=?1",
        "DELETE FROM timeline_event WHERE revision=?1",
        "UPDATE repository SET head_revision=?1-1 WHERE head_revision=?1",
        "DELETE FROM revision WHERE revision=?1",
    ] {
        tx.execute(sql, [revision]).db()?;
    }
    tx.execute("DELETE FROM change_record WHERE change_id=?", [id])
        .db()?;
    Ok(())
}

/// Restoring a deleted row can change its implicit rowid. Match complete rows and multiplicities.
fn same_rows(saved: &Value, observed: &Value) -> bool {
    if saved == observed {
        return true;
    }
    let (Some(a), Some(b)) = (saved.as_array(), observed.as_array()) else {
        return false;
    };
    let sorted = |rows: &[Value]| {
        let mut keys: Vec<_> = rows.iter().map(Value::to_string).collect();
        keys.sort_unstable();
        keys
    };
    sorted(a) == sorted(b)
}

/// Compare only durable domain projections. Ignore device-local reminders, clocks and the
/// expiring recycle-bin view. Equal sets tolerate a different physical rowid after an undo.
fn projections(saved: &Value, actual: &Value) -> bool {
    let sections: &[(&str, &[&str])] = &[
        ("inbox", &["items"]),
        ("resources", &["items", "links"]),
        ("taskflow", &["edges", "series"]),
        ("timebook", &["hours"]),
        (
            "sessionbook",
            &["citations", "origins", "series", "templates"],
        ),
        ("views", &["goals", "estimates"]),
        ("timeline", &["completed", "days"]),
    ];
    sections.iter().all(|&(name, keys)| {
        let prior = &saved["workflows"][name];
        prior.is_null()
            || keys
                .iter()
                .all(|&key| same_rows(&prior[key], &actual["workflows"][name][key]))
    })
}

/// A retained receipt is an independent witness to the historical projection. A legacy group
/// lacks a digest, so its predecessor must be witnessed unless we reached the initial revision.
fn witness(db: &Transaction<'_>, required: bool) -> Result<()> {
    let saved: Option<String> = db
        .query_row(
            "SELECT result FROM mutation_receipt
        WHERE result_revision=(SELECT head_revision FROM repository) AND json_type(result,'$.topics')='array' ORDER BY rowid DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .db()?;
    let actual = crate::meetings::snapshot(db)?;
    let Some(raw) = saved else {
        return if required && actual["revision"] != 0 {
            Err("history_gap")
        } else {
            Ok(())
        };
    };
    let saved: Value = serde_json::from_str(&raw).map_err(|_| "history_gap")?;
    let records = [
        "topicIds",
        "topics",
        "meetings",
        "points",
        "replies",
        "tasks",
        "occurrences",
        "links",
        "images",
    ];
    if !records
        .iter()
        .all(|&key| same_rows(&saved[key], &actual[key]))
        || !projections(&saved, &actual)
    {
        return Err("history_gap");
    }
    Ok(())
}

/// Copy a verified head into the output volume and replay in strict descending revision order.
fn rewind(db: &mut Connection, folder: &Path, target: i64) -> Result<Candidate> {
    let path = stage(folder)?;
    let head = capture(db, &path)?.revision;
    if !(0..=head).contains(&target) {
        return Err("history_gap");
    }
    replay(&mut open(&path, true)?, head, target)?;
    Candidate::verify(path, None, String::new())
}

/// Replay in a transaction on a private copy. Partial progress is never published.
fn replay(work: &mut Connection, head: i64, target: i64) -> Result<()> {
    let tx = work.transaction().db()?;
    let history = timeline::integrity::history(&tx)?;
    if !(history.gaps.first().copied().unwrap_or(0)..=head).contains(&target) {
        return Err("history_gap");
    }
    for revision in (target + 1..=head).rev() {
        step(&tx, revision).map_err(|_| "history_gap")?;
        if history.legacy.contains(&revision) {
            witness(&tx, true)?;
        }
    }
    // A later resource must not survive merely because its payload is no longer referenced.
    tx.execute("DELETE FROM resource_blob WHERE NOT EXISTS(SELECT 1 FROM resource r WHERE r.hash=resource_blob.hash)
        AND NOT EXISTS(SELECT 1 FROM timeline_delta d WHERE entity='resource'
        AND (d.latest->>'hash'=resource_blob.hash OR d.previous->>'hash'=resource_blob.hash))
        AND NOT EXISTS(SELECT 1 FROM mutation_receipt m,json_each(m.request,'$.proposal.rows') AS item
        WHERE m.request->>'kind'='reconcile.v1' AND item.value->>'table'='resource'
        AND (item.value->>'$.before.hash'=resource_blob.hash OR item.value->>'$.after.hash'=resource_blob.hash))",[]).db()?;
    tx.commit().db()
}

impl Source {
    /// Check the full candidate and every embedded hash before comparing or publishing.
    fn stage(&self, db: &mut Connection, folder: &Path) -> Result<Candidate> {
        let candidate = match self {
            Self::History(target) => rewind(db, folder, *target)?,
            Self::Snapshot(path, token) => Candidate::checked(path, folder, token)?,
        };
        witness(&open(&candidate.path, false)?.transaction().db()?, false)?;
        Ok(candidate)
    }

    /// Show aggregate changes without exposing whole history rows to the renderer.
    pub(crate) fn compare(&self, db: &mut Connection) -> Result<(Value, String)> {
        let current = Inventory::read(db)?;
        let staged = self.stage(db, &std::env::temp_dir())?;
        let source = &staged.inventory;
        if current.repository != source.repository || current.history != source.history {
            return Err("different_repository");
        }
        Ok(Self::report(source, &current))
    }

    /// Keep summary content identical for protected and ordinary comparisons.
    fn report(source: &Inventory, current: &Inventory) -> (Value, String) {
        let info = source.describe(Path::new(""), None, "");
        (
            json!({"revision":source.revision,"current":current.revision,
            "differences":source.differences(current),"counts":info["counts"]}),
            source.token(),
        )
    }

    /// Decrypt only into owner-managed memory and never stage plaintext on disk.
    pub(crate) fn sealed(
        &self,
        owner: &mut storage::Owner,
        save: Option<(&str, &Path)>,
    ) -> Result<(Value, String)> {
        let Self::History(target) = self else {
            return Err("protected_operation");
        };
        let current = Inventory::read(owner.connection(false)?)?;
        let mut db = storage::private_copy(&owner.bytes()?)?;
        replay(&mut db, current.revision, *target)?;
        witness(&db.transaction().db()?, false)?;
        let mut source = Inventory::read(&db)?;
        let result = Self::report(&source, &current);
        if let Some((expected, path)) = save {
            if result.1 != expected {
                return Err("source_changed");
            }
            super::rebind(&mut db, &mut source)?;
            // Repair only redundant SQLite indexes, never source rows or identities.
            db.execute_batch("REINDEX").db()?;
            if source != Inventory::read(&db)? {
                return Err("invalid_backup");
            }
            storage::check_destination(path)?;
            storage::sealed_save(&mut db, owner.keys()?, path)?;
        }
        Ok(result)
    }

    /// Rebuild the reviewed version, detach both IDs and publish only to an unused filename.
    pub(crate) fn publish(
        &self,
        db: &mut Connection,
        expected: &str,
        path: &Path,
    ) -> Result<Value> {
        unused(path, "daymark")?;
        storage::check_destination(path)?;
        let mut candidate = self.stage(db, parent(path)?)?;
        if candidate.inventory.token() != expected {
            return Err("source_changed");
        }
        detach(&mut candidate)?;
        open(&candidate.path, true)?.execute_batch("REINDEX").db()?;
        let checked = candidate.finish()?;
        read_candidate(&checked)?;
        let revision = checked.inventory.revision;
        storage::check_destination(path)?;
        publish(checked.path, path)?;
        Ok(json!({"revision":revision}))
    }
}
