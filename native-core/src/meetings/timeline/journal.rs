//! Capture typed row versions only in the transaction's private SQLite connection.

use super::{CONFLICT, INVALID};
use crate::{DbResult, Result};
use rusqlite::{Transaction, params};
use serde_json::Value;

/// Exclusive set of reversible application tables. No identities, receipts, history or blob bytes.
const TABLES: &[&str] = &[
    "inbox",
    "topic",
    "meeting",
    "point",
    "reply",
    "task",
    "occurrence",
    "planned_day",
    "meeting_task",
    "resource",
    "task_resource",
    "resource_format",
    "meeting_resource",
    "note_resource",
    "goal",
    "goal_task",
    "task_estimate",
    "task_edge",
    "task_series",
    "occurrence_skip",
    "agenda_template",
    "point_template",
    "point_origin",
    "meeting_series",
    "daily_hours",
    "hours_reminder",
    "focus_session",
    "meeting_done",
    "recycle",
    "recycle_policy",
];

/// Legacy packets contain the v4 journal with normalized plan sets only.
pub(crate) fn legacy_table(name: &str) -> bool {
    name == "plans" || TABLES.contains(&name) && !matches!(name, "inbox" | "planned_day")
}

/// Only known, validated schema columns may become SQL identifiers.
pub(crate) struct Table {
    /// Checked static SQL table name.
    pub name: &'static str,
    /// All writable columns in physical order.
    pub columns: Vec<String>,
    /// Columns identifying one row.
    pub keys: Vec<String>,
}

impl Table {
    /// Database history is portable and cannot supply code or column names.
    pub fn load(db: &Transaction<'_>, name: &str) -> Result<Self> {
        let name = TABLES
            .iter()
            .find(|t| **t == name)
            .copied()
            .ok_or(INVALID)?;
        let mut query = db
            .prepare("SELECT name,pk FROM pragma_table_info(?1,'main') ORDER BY cid")
            .db()?;
        let mut rows = query.query([name]).db()?;
        let mut columns = vec![];
        let mut keys = vec![];
        while let Some(row) = rows.next().db()? {
            let column: String = row.get(0).db()?;
            if !column
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_')
            {
                return Err(INVALID);
            }
            if row.get::<_, i64>(1).db()? > 0 {
                keys.push(column.clone());
            }
            columns.push(column);
        }
        if keys.is_empty() {
            return Err(CONFLICT);
        }
        Ok(Self {
            name,
            columns,
            keys,
        })
    }

    /// Convert one SQL row to JSON while preserving integers, text and null.
    pub fn projection(&self, alias: &str) -> String {
        let fields = self
            .columns
            .iter()
            .map(|c| format!("'{c}',{alias}.\"{c}\""))
            .collect::<Vec<_>>()
            .join(",");
        format!("json_object({fields})")
    }

    /// Temporary triggers also observe cascades, generated successors and batch moves.
    fn watch(&self, db: &Transaction<'_>) -> Result<()> {
        let name = self.name;
        let old = self.projection("OLD");
        let new = self.projection("NEW");
        for (operation, before, after) in [
            ("INSERT", "NULL", new.as_str()),
            ("DELETE", old.as_str(), "NULL"),
            ("UPDATE", old.as_str(), new.as_str()),
        ] {
            db.execute_batch(&format!("CREATE TEMP TRIGGER track_{name}_{operation}
                AFTER {operation} ON main.\"{name}\" BEGIN
                INSERT INTO timeline_stage(entity,previous,latest) VALUES ('{name}',{before},{after});
                END;")).db()?;
        }
        Ok(())
    }
}

/// Install once per connection. A v4 connection upgraded in place already has the staging
/// table and all the original triggers, but needs the new Inbox triggers before its next edit.
pub(super) fn capture(db: &Transaction<'_>) -> Result<()> {
    let (ready, needs_inbox): (bool, bool) = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='timeline_stage'),
                NOT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='track_inbox_INSERT')
                AND EXISTS(SELECT 1 FROM main.sqlite_schema WHERE name='inbox')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .db()?;
    if ready {
        if needs_inbox {
            Table::load(db, "inbox")?.watch(db)?;
        }
        return db.execute_batch("DELETE FROM temp.timeline_stage").db();
    }
    db.execute_batch("CREATE TEMP TABLE timeline_stage(entity TEXT,previous TEXT,latest TEXT)")
        .db()?;
    for name in TABLES {
        if *name == "inbox" && !needs_inbox {
            continue;
        }
        Table::load(db, name)?.watch(db)?;
    }
    Ok(())
}

/// Use a short operation name. Never embed user content or clipboard data in the action.
fn action(input: &Value) -> String {
    let group = input["feature"]
        .as_str()
        .unwrap_or_else(|| input["kind"].as_str().unwrap_or("edit"));
    if let Some(part) = input["edit"]["kind"]
        .as_str()
        .or(input["edit"]["field"].as_str())
    {
        format!("{group}.{part}")
    } else {
        group.to_owned()
    }
}

/// Add stable owners to each delta for targeted review and conflict checks.
fn index(db: &Transaction<'_>) -> Result<()> {
    db.execute_batch("WITH rows AS (
      SELECT row_number() OVER (ORDER BY rowid) AS seq,entity,previous,latest,coalesce(latest,previous) AS item
      FROM temp.timeline_stage WHERE previous IS NOT latest
    )
    INSERT INTO timeline_delta(revision,seq,entity,previous,latest,meeting_id,occurrence_id)
    SELECT head_revision,seq,entity,previous,latest,
        CASE WHEN entity='meeting' OR (entity='recycle' AND item->>'kind'='meeting') THEN item->>'id'
             WHEN entity='reply' THEN (SELECT meeting_id FROM point WHERE id=item->>'point_id')
             ELSE item->>'meeting_id' END,
        CASE WHEN entity='occurrence' THEN item->>'id' ELSE item->>'occurrence_id' END
      FROM rows CROSS JOIN repository").db()
}

/// Commit exactly one event per changed action. A failed side effect rolls back the entire group.
pub(super) fn record(db: &Transaction<'_>, input: &Value, _target: &str) -> Result<()> {
    let operation = action(input);
    // A once-only reminder claim is a delivery marker, never a user action.
    if operation == "timebook.claim" {
        return Ok(());
    }
    let inverse = (operation == "timeline.undo")
        .then(|| input["edit"]["revision"].as_i64())
        .flatten();
    let time = super::now(db)?;
    if operation != "fixture.remove" {
        super::bin::observe(db, time, &operation)?;
    }
    db.execute(
        "INSERT INTO timeline_event(revision,action,device_id,recorded_ms,undo_of)
         SELECT head_revision,?1,(SELECT id FROM temp.device_identity),?2,?3 FROM repository",
        params![operation, time, inverse],
    )
    .db()?;
    index(db)?;
    let blocked: bool = db
        .query_row(
            "SELECT EXISTS(
        SELECT 1 FROM timeline_delta d JOIN recycle r ON r.kind='meeting' AND d.meeting_id=r.id
        WHERE d.revision=(SELECT head_revision FROM repository) AND d.entity<>'recycle')",
            [],
            |r| r.get(0),
        )
        .db()?;
    if blocked {
        return Err(CONFLICT);
    }
    super::bin::retire(db, time)
}

/// Remote changes carry their own recycle markers. Record the rows actually merged
/// without emitting local deletion markers or re-running a remote side effect.
pub(crate) fn received(db: &Transaction<'_>, device: &str, action: &str) -> Result<()> {
    db.execute(
        "INSERT INTO timeline_event(revision,action,device_id,recorded_ms)
         SELECT head_revision,?1,?2,?3 FROM repository
         WHERE EXISTS(SELECT 1 FROM temp.timeline_stage WHERE previous IS NOT latest)",
        params![action, device, super::now(db)?],
    )
    .db()?;
    index(db)?;
    super::integrity::received(db)
}
