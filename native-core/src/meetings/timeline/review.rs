//! Small event headers in normal snapshots. Full bodies are fetched only on explicit comparison.

use super::{CONFLICT, INVALID, bin, patch, request};
use crate::{DbResult, Result};
use rusqlite::{Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};

/// Page through history or compare an exact committed revision.
#[derive(Deserialize)]
#[serde(
    deny_unknown_fields,
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Query {
    /// Aggregate completion and focus without device identifiers.
    Report {},
    /// Load grouped source IDs for interactive filters.
    Activity {
        /// Exclusive page cursor.
        before: Option<i64>,
    },
    /// Request another descending page or restrict to one meeting.
    Events {
        /// Exclusive upper revision bound.
        before: Option<i64>,
        /// Specific meeting, including edits to its answers.
        meeting_id: Option<Value>,
    },
    /// Compare the previous and resulting values with today's committed values.
    Compare {
        /// Stable revision number in this repository.
        revision: i64,
    },
}

/// Stable ordering for two edits with identical times. Limit receipt overhead to one short page.
pub fn events(db: &Transaction<'_>, before: Option<i64>, meeting: Option<&str>) -> Result<Value> {
    let mut query = db
        .prepare(
            "SELECT e.revision,e.action,e.recorded_ms,e.device_id,
        c.change_id,c.affected_id,EXISTS(SELECT 1 FROM timeline_event u WHERE u.undo_of=e.revision)
        FROM timeline_event e JOIN revision r USING(revision) JOIN change_record c USING(change_id)
        WHERE e.revision<?1 AND (?2 IS NULL OR EXISTS(
           SELECT 1 FROM timeline_delta d WHERE d.revision=e.revision AND d.meeting_id=?2))
        ORDER BY e.revision DESC LIMIT 20",
        )
        .db()?;
    let events=query.query_map(params![before.unwrap_or(i64::MAX),meeting],|r|Ok(json!({
        "revision":r.get::<_,i64>(0)?,"action":r.get::<_,String>(1)?,"time":r.get::<_,i64>(2)?,
        "device":r.get::<_,String>(3)?,"change":r.get::<_,String>(4)?,"target":r.get::<_,String>(5)?,
        "undone":r.get::<_,bool>(6)?
    }))).db()?.collect::<rusqlite::Result<Vec<_>>>().db()?;
    Ok(Value::Array(events))
}

/// Expired entries cannot be reopened through their old action or via a historical shortcut.
fn compare(db: &Transaction<'_>, revision: i64) -> Result<Value> {
    let changes = patch::load(db, revision)?;
    if changes.is_empty() {
        return Err(INVALID);
    }
    if !bin::available(db, revision)? {
        return Err(CONFLICT);
    }
    let rows = changes
        .iter()
        .map(|c| c.detail(db))
        .collect::<Result<Vec<_>>>()?;
    let head: i64 = db
        .query_row("SELECT head_revision FROM repository", [], |r| r.get(0))
        .db()?;
    // Reverse order means only the first entry for a key describes its final state.
    let mut seen = std::collections::BTreeSet::new();
    let matches = changes.iter().zip(&rows).all(|(c, r)| {
        !seen.insert(c.identity()) || (r["current"] == r["after"] && c.name_available(db))
    });
    Ok(json!({"changes":rows, "reviewedAt":head,
        "canUndo":matches && patch::eligible(db,revision)?,
        "canRestore":changes.iter().all(patch::Change::editorial)}))
}

/// Check identity shape even for read-only pages.
pub fn inspect(db: &Transaction<'_>, query: &Value) -> Result<Value> {
    match serde_json::from_value(query.clone()).map_err(|_| INVALID)? {
        Query::Events { before, meeting_id } => Ok(json!({"events":events(
            db,
            before,
            meeting_id.as_ref().map(request::id).transpose()?,
        )?})),
        Query::Report {} => super::report::summary(db),
        Query::Activity { before } => super::report::activity(db, before),
        Query::Compare { revision } => compare(db, revision),
    }
}
