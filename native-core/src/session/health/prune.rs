//! Selective rollback deletes only exact original rows. Dependencies protect whole owner groups.

use super::BAD;
use crate::{DbResult, Result, meetings::timeline::journal::Table};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

/// A checked insertion recorded by the original batch.
struct Added {
    /// Name from a closed list and verified primary keys.
    table: Table,
    /// Full expected immutable row for comparison.
    value: Value,
}

/// The device receipt binds the journal to the actual insertions before the transaction commits.
pub(super) fn digest(tx: &Transaction<'_>, revision: i64) -> Result<String> {
    let s: String = tx
        .query_row(
            "SELECT json_group_array(json_array(entity,previous,latest) ORDER BY seq)
        FROM timeline_delta WHERE revision=?",
            [revision],
            |r| r.get(0),
        )
        .db()?;
    Ok(format!("{:x}", Sha256::digest(s.as_bytes())))
}

/// Read children before parents. No other tables or edited values may become a deletion intent.
fn rows(tx: &Transaction<'_>, revision: i64) -> Result<Vec<Added>> {
    let mut statement=tx.prepare("SELECT entity,latest FROM timeline_delta WHERE revision=? AND previous IS NULL ORDER BY seq DESC LIMIT 16").db()?;
    let mut cursor = statement.query([revision]).db()?;
    let mut rows = Vec::new();
    while let Some(row) = cursor.next().db()? {
        let table = Table::load(tx, &row.get::<_, String>(0).db()?)?;
        let value = serde_json::from_str(&row.get::<_, String>(1).db()?).map_err(|_| BAD)?;
        rows.push(Added { table, value });
    }
    if rows.len() != 15 {
        return Err("history_gap");
    }
    Ok(rows)
}

/// Preserve an edited meeting with its replies, and a referenced task with its dates.
fn groups(rows: &[Added]) -> Result<BTreeMap<(u8, &str), Vec<&Added>>> {
    let meeting = rows.iter().find(|r| r.table.name == "meeting").ok_or(BAD)?;
    let mut result = BTreeMap::new();
    for row in rows {
        let val = &row.value;
        let (rank, id) = match row.table.name {
            "meeting" | "point" | "reply" | "meeting_task" => (0, &meeting.value["id"]),
            "task" => (1, &val["id"]),
            "occurrence" | "task_resource" => (1, &val["task_id"]),
            "planned_day" => {
                let item = rows
                    .iter()
                    .find(|r| r.table.name == "occurrence" && r.value["id"] == val["occurrence_id"])
                    .ok_or(BAD)?;
                (1, &item.value["task_id"])
            }
            "resource" => (2, &val["id"]),
            "topic" => (3, &val["id"]),
            _ => return Err(BAD),
        };
        result
            .entry((rank, id.as_str().ok_or(BAD)?))
            .or_insert_with(Vec::new)
            .push(row);
    }
    Ok(result)
}

/// Match all columns, not just primary keys. Foreign-key restrictions protect user additions.
fn delete(tx: &Transaction<'_>, row: &Added) -> Result<bool> {
    let condition = row
        .table
        .columns
        .iter()
        .map(|name| format!("\"{name}\" IS ?1->>'{name}'"))
        .collect::<Vec<_>>()
        .join(" AND ");
    let sql = format!("DELETE FROM \"{}\" WHERE {condition}", row.table.name);
    match tx.execute(&sql, [row.value.to_string()]) {
        Ok(n) => Ok(n == 1),
        Err(rusqlite::Error::SqliteFailure(e, _))
            if e.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            Ok(false)
        }
        Err(_) => Err("storage_error"),
    }
}

/// Any unexpected cascade, missing row, edit or recycle marker means the group must stay.
fn exact(tx: &Transaction<'_>, id: &str, members: &[&Added]) -> Result<bool> {
    let recycled = tx
        .query_row("SELECT 1 FROM recycle WHERE id=?", [id], |_| Ok(()))
        .optional()
        .db()?;
    if recycled.is_some() {
        return Ok(false);
    }
    let count = || {
        tx.query_row("SELECT count(*) FROM temp.timeline_stage", [], |r| {
            r.get::<_, i64>(0)
        })
        .db()
    };
    let before = count()?;
    for row in members {
        if !delete(tx, row)? {
            return Ok(false);
        }
    }
    Ok(count()? == before + members.len() as i64)
}

/// Rehearsal and application run exactly the same guarded savepoints. Keep shared bytes.
pub(super) fn apply(tx: &Transaction<'_>, revision: i64, expected: &str) -> Result<Value> {
    if digest(tx, revision)? != expected {
        return Err("history_gap");
    }
    let rows = rows(tx, revision)?;
    let mut details = vec![];
    let mut removed = 0;
    for ((rank, id), members) in groups(&rows)? {
        let kind = ["meeting", "task", "resource", "topic"][rank as usize];
        let title = members.last().ok_or(BAD)?.value["title"]
            .as_str()
            .ok_or(BAD)?;
        tx.execute_batch("SAVEPOINT item").db()?;
        let remove = exact(tx, id, &members)?;
        if remove {
            removed += members.len();
        } else {
            tx.execute_batch("ROLLBACK TO item").db()?;
        }
        tx.execute_batch("RELEASE item").db()?;
        details
            .push(json!({"kind":kind,"id":id,"title":title,"remove":remove,"count":members.len()}));
    }
    Ok(json!({"removed":removed,"kept":rows.len()-removed,"details":details}))
}
