//! Validate every field against the locally installed journal schema before preparing SQL.
use super::{BAD, journal, wire::Row};
use crate::{DbResult, Result, meetings::timeline::journal::Table};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// Names come only from the locally verified physical schema.
fn columns(fields: &[String]) -> String {
    fields
        .iter()
        .map(|name| format!("\"{name}\""))
        .collect::<Vec<_>>()
        .join(",")
}

/// Use IS to compare optional scalar values precisely.
fn predicate(table: &Table) -> String {
    table
        .keys
        .iter()
        .map(|key| format!("\"{key}\" IS ?1->>'{key}'"))
        .collect::<Vec<_>>()
        .join(" AND ")
}

/// Ensure projected keys and every changed field exist and cannot be replaced through a value.
fn checked(db: &Transaction<'_>, row: &Row) -> Result<Table> {
    let table = Table::load(db, &row.table).map_err(|_| BAD)?;
    if row.table == "planned_day" || !row.item().is_object() {
        return Err(BAD);
    }
    for version in [&row.before, &row.after]
        .into_iter()
        .filter(|v| !v.is_null())
    {
        let fields = version.as_object().ok_or(BAD)?;
        if fields
            .values()
            .any(|v| v.is_array() || v.is_object() || v.is_boolean())
            || fields.len() != table.columns.len()
            || table.columns.iter().any(|f| !fields.contains_key(f))
            || table
                .keys
                .iter()
                .any(|k| version[k].is_null() || version[k] != row.item()[k])
        {
            return Err(BAD);
        }
    }
    Ok(table)
}

/// Decode a grouped set of plans. Duplicate days are eliminated only on this occurrence.
pub(super) fn plans(item: &Value) -> Result<BTreeSet<String>> {
    serde_json::from_value(item["days"].clone()).map_err(|_| BAD)
}

/// Resolve local values with their full, stable identity.
pub(super) fn current(db: &Transaction<'_>, row: &Row) -> Result<Value> {
    if row.table == "plans" {
        let id = row.before["occurrence_id"].as_str().ok_or(BAD)?;
        if row.before["occurrence_id"] != row.after["occurrence_id"] {
            return Err(BAD);
        }
        plans(&row.before)?;
        plans(&row.after)?;
        return Ok(json!({"occurrence_id":id,"days":journal::days(db,id)?}));
    }
    let table = checked(db, row)?;
    let sql = format!(
        "SELECT {} FROM \"{}\" WHERE {}",
        table.projection(table.name),
        table.name,
        predicate(&table)
    );
    let raw: Option<String> = db
        .query_row(&sql, [row.item().to_string()], |r| r.get(0))
        .optional()
        .db()?;
    raw.map_or(Ok(Value::Null), |s| {
        serde_json::from_str(&s).map_err(|_| BAD)
    })
}

/// Apply only the reviewed assignment differences.
fn schedule(db: &Transaction<'_>, row: &Row) -> Result<()> {
    let id = row.item()["occurrence_id"].as_str().ok_or(BAD)?;
    let before = plans(&row.before)?;
    let after = plans(&row.after)?;
    for day in before.difference(&after) {
        db.execute(
            "DELETE FROM planned_day WHERE occurrence_id=? AND day=?",
            [id, day],
        )
        .db()?;
    }
    for day in after.difference(&before) {
        db.execute(
            "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)",
            [id, day],
        )
        .db()?;
    }
    Ok(())
}

/// Never materialize a second resource for corrupted or missing bytes.
fn validate(db: &Transaction<'_>, row: &Row) -> Result<()> {
    if row.table == "resource" && !row.after.is_null() {
        let hash = row.after["hash"].as_str().ok_or(BAD)?;
        db.query_row("SELECT 1 FROM resource_blob WHERE hash=?", [hash], |_| {
            Ok(())
        })
        .map_err(|_| BAD)?;
    }
    if row.table == "topic" && !row.after.is_null() {
        crate::meetings::topics::unique(
            db,
            row.after["title"].as_str().ok_or(BAD)?,
            row.after["id"].as_str().ok_or(BAD)?,
        )?;
    }
    Ok(())
}

/// Update exactly one reviewed identity. Rebase a foreign deletion marker onto the next local revision.
pub(super) fn apply(db: &Transaction<'_>, row: &Row) -> Result<()> {
    if row.before == row.after {
        return Ok(());
    }
    if row.table == "plans" {
        return schedule(db, row);
    }
    let table = checked(db, row)?;
    validate(db, row)?;
    if row.after.is_null() {
        let sql = format!("DELETE FROM \"{}\" WHERE {}", table.name, predicate(&table));
        // Every direct row write is captured by exactly one timeline trigger.
        // Any additional row is an unreviewed cascade. Abort the entire transaction
        // even when a new dependency appeared after the initial conflict was held.
        let tail = || {
            db.query_row(
                "SELECT coalesce(max(rowid),0) FROM temp.timeline_stage",
                [],
                |r| r.get::<_, i64>(0),
            )
            .db()
        };
        let before = tail()?;
        db.execute(&sql, [row.before.to_string()]).db()?;
        if tail()? != before + 1 {
            return Err("sync_missing_base");
        }
        return Ok(());
    }
    let mut data = row.after.clone();
    if row.table == "recycle" {
        data["revision"] = json!(journal::head(db)? + 1);
    }
    let fields = columns(&table.columns);
    let values = table
        .columns
        .iter()
        .map(|name| format!("?1->>'{name}'"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "INSERT INTO \"{}\" ({fields}) VALUES({values})
         ON CONFLICT({}) DO UPDATE SET ({fields})=({values})",
        table.name,
        columns(&table.keys)
    );
    db.execute(&sql, [data.to_string()]).db()?;
    Ok(())
}

/// Stable row key for coalescing multiple writes made by a single command.
pub(super) fn key(db: &Transaction<'_>, row: &Row) -> Result<String> {
    if row.table == "plans" {
        return Ok(format!("plans:{}", row.item()["occurrence_id"]));
    }
    let table = checked(db, row)?;
    Ok(format!(
        "{}:{}",
        table.name,
        json!(
            table
                .keys
                .iter()
                .map(|k| &row.item()[k])
                .collect::<Vec<_>>()
        )
    ))
}

/// Preserve initial dependencies but collapse intermediate edits within one atomic command.
pub(super) fn grouped(db: &Transaction<'_>, rows: &[Row]) -> Result<Vec<Row>> {
    let mut keys = std::collections::BTreeMap::<String, usize>::new();
    let mut result: Vec<(usize, Row)> = vec![];
    for (index, row) in rows.iter().enumerate() {
        let identity = key(db, row)?;
        if let Some(position) = keys.get(&identity) {
            let (order, existing) = &mut result[*position];
            if existing.after != row.before {
                return Err(BAD);
            }
            // Coalescing an update and a deletion must keep the actual deletion
            // after its dependents, even when the update was the first operation.
            if row.after.is_null() {
                *order = index;
            }
            existing.after = row.after.clone();
        } else {
            keys.insert(identity, result.len());
            result.push((index, row.clone()));
        }
    }
    result.retain(|(_, row)| row.before != row.after);
    // Remove assignments before deleting parents. Restore parents before assignments.
    result.sort_by_key(|(index, row)| match row.table.as_str() {
        "plans" if row.after["days"] == json!([]) => (0, *index),
        "plans" => (2, *index),
        _ => (1, *index),
    });
    Ok(result.into_iter().map(|(_, row)| row).collect())
}
