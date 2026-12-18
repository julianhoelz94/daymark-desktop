//! Meeting and planning commands for the repository bound by the native host.

mod agenda;
pub(crate) mod device;
mod planner;
pub(crate) mod resources;
mod sessionbook;
mod taskflow;
mod timebook;
pub(crate) mod timeline;
mod views;
mod workflow;

mod records;
mod request;
pub(crate) mod topics;
mod week;

use crate::{DbResult, Result};
use request::{Command, Write};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::Value;

/// Read the current revision within the transaction that will serve the command.
fn require_revision(db: &Transaction<'_>, expected: i64) -> Result<()> {
    let head: i64 = db
        .query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
        .db()?;
    if expected != head {
        return Err("stale_revision");
    }
    Ok(())
}

/// Reject damaged JSON without leaking stored notes or internal diagnostic text.
fn stored(json: &str) -> Result<Value> {
    serde_json::from_str(json).map_err(|_| "storage_error")
}

/// Project ordered records and relationships in a single consistent read.
pub(crate) fn snapshot(db: &Transaction<'_>) -> Result<Value> {
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .db()?;
    let projection = if version < 3 {
        include_str!("legacy.sql")
    } else if version == 3 {
        include_str!("snapshot.sql")
    } else {
        include_str!("projection.sql")
    };
    let json: String = db.query_row(projection, [], |row| row.get(0)).db()?;
    let mut snapshot = stored(&json)?;
    if version >= 4 {
        topics::distinguish(&mut snapshot)?;
        snapshot["workflows"] = workflow::view(db)?;
    }
    Ok(snapshot)
}

/// A replay returns the original snapshot even after later edits. Comparing JSON
/// objects also permits changes to serialization key order between desktop builds.
fn replay(db: &Transaction<'_>, mutation_id: &str, input: &Value) -> Result<Option<Value>> {
    let receipt: Option<(String, String)> = db
        .query_row(
            "SELECT request,result FROM mutation_receipt WHERE mutation_id=?",
            [mutation_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .db()?;
    let Some((request, result)) = receipt else {
        return Ok(None);
    };
    let mut original = stored(&request)?;
    // A native integrity witness is not part of the caller's idempotency key.
    if let Some(fields) = original.as_object_mut() {
        fields.remove("timelineGroupV1");
    }
    if original != *input {
        return Err("mutation_conflict");
    }
    stored(&result).map(Some)
}

/// Record one activity and advance the repository exactly once per real change.
fn advance(db: &Transaction<'_>, kind: &str, target: &str, base: i64) -> Result<()> {
    request::id(&Value::from(target))?;
    let change = records::new_id();
    db.execute(
        "INSERT INTO change_record(change_id,history_id,operation,affected_id,base_revision)
         SELECT ?,history_id,?,?,head_revision FROM repository",
        [&change, kind, target],
    )
    .db()?;
    db.execute(
        "INSERT INTO revision(revision,change_id) VALUES(?,?)",
        params![base + 1, change],
    )
    .db()?;
    db.execute("UPDATE repository SET head_revision=?", [base + 1])
        .db()?;
    Ok(())
}

/// Changes and no-ops both receive a durable receipt, inside the same transaction.
fn mutate(db: &Transaction<'_>, request: Write<'_>) -> Result<Value> {
    let mut input = serde_json::to_value(&request).map_err(|_| "storage_error")?;
    if input["kind"] == "workflow" && input["feature"] == "resources" {
        input["edit"] = resources::receipt(&input["edit"])?;
    }
    if input["kind"] == "week" {
        input["edit"] = week::receipt(&input["edit"])?;
    }
    if let Some(result) = replay(db, request.mutation_id, &input)? {
        return Ok(result);
    }
    let base = request.expected_revision;
    require_revision(db, base)?;
    device::ensure(db, None)?;
    timeline::capture(db)?;
    if let Some(target) = records::apply(db, &request.operation)? {
        advance(
            db,
            input["kind"].as_str().ok_or("storage_error")?,
            &target,
            base,
        )?;
        timeline::record(db, &input, &target)?;
        if let Some(marker) = timeline::integrity::current(db)? {
            input["timelineGroupV1"] = marker;
        }
    }
    let result = snapshot(db)?;
    db.execute(
        "INSERT INTO mutation_receipt(mutation_id,request,result_revision,result)
         SELECT ?,?,head_revision,? FROM repository",
        params![request.mutation_id, input.to_string(), result.to_string()],
    )
    .db()?;
    Ok(result)
}

/// Execute a version 1 JSON command on a connection from the window's repository owner.
/// Returns a snapshot after commit. Writers acquire the lock before checking receipts
/// or revisions. Reads work on read-only repositories and never create receipts.
///
/// # Errors
/// Returns a stable command error for invalid input, conflicting retries, stale views,
/// invalid record references or missing assignments. Storage failures return a redacted
/// code. An uncommitted transaction rolls back on drop, leaving the caller free to retry.
pub fn execute(db: &mut Connection, request: Value) -> Result<Value> {
    match request::decode(&request)? {
        Command::Timeline(expected, query) => {
            let tx = db.transaction().db()?;
            require_revision(&tx, expected)?;
            let result = timeline::review(&tx, query)?;
            tx.commit().db()?;
            Ok(result)
        }
        Command::Read(expected) => {
            let tx = db.transaction().db()?;
            if let Some(revision) = expected {
                require_revision(&tx, revision)?
            }
            let result = snapshot(&tx)?;
            tx.commit().db()?;
            Ok(result)
        }
        Command::Write(write) => {
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .db()?;
            let result = mutate(&tx, write)?;
            tx.commit().db()?;
            Ok(result)
        }
    }
}
