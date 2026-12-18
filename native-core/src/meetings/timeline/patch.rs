//! Replay only database-owned row differences using validated column names and bound values.

use super::{CONFLICT, INVALID, bin, journal::Table};
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Value, json};

/// Stored values are parsed independently from the reviewer's choice.
pub(super) struct Change {
    /// Checked schema and primary keys.
    table: Table,
    /// Absent for an insertion.
    previous: Value,
    /// Absent for a removal.
    latest: Value,
}

/// Parse a complete row or the absence of one. No arbitrary object keys become SQL.
fn row(value: Option<String>, table: &Table) -> Result<Value> {
    let Some(text) = value else {
        return Ok(Value::Null);
    };
    let item: Value = serde_json::from_str(&text).map_err(|_| CONFLICT)?;
    let fields = item.as_object().ok_or(CONFLICT)?;
    if fields.len() != table.columns.len() || !table.columns.iter().all(|c| fields.contains_key(c))
    {
        return Err(CONFLICT);
    }
    Ok(item)
}

/// Load in reverse statement order so dependants are removed before their parents.
pub(super) fn load(db: &Transaction<'_>, revision: i64) -> Result<Vec<Change>> {
    let mut statement = db
        .prepare(
            "SELECT entity,previous,latest FROM timeline_delta WHERE revision=? ORDER BY seq DESC",
        )
        .db()?;
    let mut rows = statement.query([revision]).db()?;
    let mut changes = vec![];
    while let Some(r) = rows.next().db()? {
        let table = Table::load(db, &r.get::<_, String>(0).db()?)?;
        let previous = row(r.get(1).db()?, &table)?;
        let latest = row(r.get(2).db()?, &table)?;
        if previous == latest {
            return Err(CONFLICT);
        }
        changes.push(Change {
            table,
            previous,
            latest,
        });
    }
    Ok(changes)
}

/// Select only exact matches. Comparison with NULL is intentional for optional values.
fn equal(columns: &[String], index: usize, separator: &str) -> String {
    columns
        .iter()
        .map(|c| format!("\"{c}\" IS ?{index}->>'{c}'"))
        .collect::<Vec<_>>()
        .join(separator)
}

impl Change {
    /// Identify the current row using the key after the change, or the deleted key.
    fn key(&self) -> String {
        if self.latest.is_null() {
            self.previous.to_string()
        } else {
            self.latest.to_string()
        }
    }

    /// A group may both remove and insert the same Tuesday when two plans move together.
    pub fn identity(&self) -> (&'static str, Vec<String>) {
        let item = if self.latest.is_null() {
            &self.previous
        } else {
            &self.latest
        };
        (
            self.table.name,
            self.table
                .keys
                .iter()
                .map(|name| item[name].to_string())
                .collect(),
        )
    }

    /// Retrieve current content independently for an on-demand comparison.
    fn current(&self, db: &Transaction<'_>) -> Result<Value> {
        let name = self.table.name;
        let sql = format!(
            "SELECT {} FROM \"{name}\" WHERE {}",
            self.table.projection(name),
            equal(&self.table.keys, 1, " AND ")
        );
        let current = db
            .query_row(&sql, [self.key()], |r| r.get(0))
            .optional()
            .db()?;
        row(current, &self.table)
    }

    /// Only changed fields participate in a checked correction of meeting content.
    fn fields(&self) -> Vec<String> {
        self.table
            .columns
            .iter()
            .filter(|c| self.previous[*c] != self.latest[*c])
            .cloned()
            .collect()
    }

    /// Return user-facing differences without embedding those bodies in the normal snapshot.
    pub fn detail(&self, db: &Transaction<'_>) -> Result<Value> {
        Ok(
            json!({"entity":self.table.name,"before":self.previous,"after":self.latest,
            "current":self.current(db)?,"fields":self.fields()}),
        )
    }

    /// Topic names share one normalized namespace, even when another device reused an old title.
    pub fn name_available(&self, db: &Transaction<'_>) -> bool {
        if self.table.name != "topic" || self.previous["title"] == self.latest["title"] {
            return true;
        }
        let Some(title) = self.previous["title"].as_str() else {
            return self.previous.is_null();
        };
        let id = self.previous["id"].as_str().unwrap_or_default();
        super::super::topics::unique(db, title, id).is_ok()
    }

    /// Only editorial fields can be applied over another deliberately reviewed version.
    pub fn editorial(&self) -> bool {
        if self.previous.is_null() || self.latest.is_null() {
            return false;
        }
        self.fields().iter().all(|c| {
            matches!(
                (self.table.name, c.as_str()),
                ("meeting", "title" | "note" | "decision" | "day") | ("point" | "reply", "text")
            )
        })
    }

    /// Reapply selected fields only. Other changes on the same row stay intact.
    fn update(&self, db: &Transaction<'_>, after: bool) -> Result<bool> {
        let fields = self.fields();
        let assignments = fields
            .iter()
            .map(|c| format!("\"{c}\"=?1->>'{c}'"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "UPDATE \"{}\" SET {assignments} WHERE {} AND NOT ({})",
            self.table.name,
            equal(&self.table.keys, 2, " AND "),
            equal(&fields, 1, " AND ")
        );
        let value = if after { &self.latest } else { &self.previous };
        db.execute(&sql, params![value.to_string(), self.key()])
            .map(|n| n == 1)
            .map_err(|_| CONFLICT)
    }

    /// Undo one operation, retaining shared resource bytes and rejecting stale versions.
    fn reverse(&self, db: &Transaction<'_>) -> Result<()> {
        if self.current(db)? != self.latest || !self.name_available(db) {
            return Err(CONFLICT);
        }
        let table = self.table.name;
        if self.previous.is_null() {
            let sql = format!(
                "DELETE FROM \"{table}\" WHERE {}",
                equal(&self.table.keys, 1, " AND ")
            );
            db.execute(&sql, [self.key()]).map_err(|_| CONFLICT)?;
        } else if self.latest.is_null() {
            let fields = self
                .table
                .columns
                .iter()
                .map(|c| format!("?1->>'{c}'"))
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!("INSERT INTO \"{table}\" VALUES({fields})");
            db.execute(&sql, [self.previous.to_string()])
                .map_err(|_| CONFLICT)?;
        } else {
            self.update(db, false)?;
        }
        Ok(())
    }
}

/// Read the original affected ID even when a group reversed several task occurrences.
fn target(db: &Transaction<'_>, revision: i64) -> Result<String> {
    db.query_row(
        "SELECT affected_id FROM revision JOIN change_record USING(change_id) WHERE revision=?",
        [revision],
        |r| r.get(0),
    )
    .optional()
    .db()?
    .ok_or(INVALID)
}

/// Compare and undo must reject the same outstanding edits and missing dependencies.
/// A later change and its reversal cancel only when both follow the reviewed revision.
/// A device handoff can remove and insert a reminder together, so check the net row count.
pub fn eligible(db: &Transaction<'_>, revision: i64) -> Result<bool> {
    let blocked: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM timeline_event
            WHERE undo_of=?1 OR (revision=?1 AND (undo_of IS NOT NULL OR action IN ('fixture.add','fixture.remove'))))
        OR EXISTS(
            SELECT 1 FROM timeline_delta a JOIN timeline_delta b USING(occurrence_id)
            JOIN timeline_event e ON e.revision=b.revision
            WHERE a.revision=?1 AND b.revision>?1
              AND (a.entity IN ('planned_day','occurrence_skip')
                   OR (a.entity='occurrence' AND a.previous IS NULL))
              AND (e.undo_of IS NULL OR e.undo_of<?1)
              AND NOT EXISTS(SELECT 1 FROM timeline_event u WHERE u.undo_of=b.revision))
        OR EXISTS(
            SELECT 1 FROM timeline_delta WHERE revision=?1 AND entity='hours_reminder'
            GROUP BY revision
            HAVING (SELECT count(*) FROM hours_reminder)
                   + sum((latest IS NULL) - (previous IS NULL)) > 1)
        OR EXISTS(
            SELECT 1 FROM timeline_delta d JOIN recycle r ON d.entity='task'
              AND coalesce(d.latest,d.previous)->>'id'=r.id AND r.kind='task'
            WHERE d.revision=?1 AND r.revision<>?1)",
            [revision],
            |r| r.get(0),
        )
        .db()?;
    Ok(!blocked && bin::available(db, revision)?)
}

/// A cascade touching even one unreviewed relationship cancels the entire undo.
pub fn undo(db: &Transaction<'_>, revision: i64) -> Result<Option<String>> {
    let target = target(db, revision)?;
    if !eligible(db, revision)? {
        return Err(CONFLICT);
    }
    reverse_group(db, revision)?;
    Ok(Some(target))
}

/// Reverse a whole group in a private recovery candidate or after ordinary undo authorization.
pub(crate) fn reverse_group(db: &Transaction<'_>, revision: i64) -> Result<()> {
    let changes = load(db, revision)?;
    if changes.is_empty() {
        return Err(CONFLICT);
    }
    for change in &changes {
        change.reverse(db)?;
    }
    let count: i64 = db
        .query_row("SELECT count(*) FROM temp.timeline_stage", [], |row| {
            row.get(0)
        })
        .db()?;
    if count != changes.len() as i64 {
        return Err(CONFLICT);
    }
    Ok(())
}

/// Recheck the comparison's head even if the display was refreshed during a modal review.
pub fn restore(
    db: &Transaction<'_>,
    revision: i64,
    reviewed: i64,
    after: bool,
) -> Result<Option<String>> {
    super::super::require_revision(db, reviewed)?;
    let target = target(db, revision)?;
    let changes = load(db, revision)?;
    if !bin::available(db, revision)?
        || changes.is_empty()
        || !changes.iter().all(Change::editorial)
    {
        return Err(CONFLICT);
    }
    let mut changed = false;
    for change in changes {
        if change.current(db)?.is_null() {
            return Err(CONFLICT);
        }
        changed |= change.update(db, after)?;
    }
    Ok(changed.then_some(target))
}
