//! Offline diagnostics contain only reviewed measurements. Never return SQL, labels or identifiers.

use super::{BAD, GAP};
use crate::{
    DbResult, Result,
    storage::{self, LockedFile},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::Path;
use tempfile::NamedTempFile;

/// A malformed structure or failed query is a failed check, never an empty result.
fn clear(db: &Connection, sql: &str) -> bool {
    db.query_row(sql, [], |r| r.get::<_, bool>(0))
        .unwrap_or(false)
}

/// Recompute each blob digest independently from declared lengths and existing links.
fn bytes(db: &Connection) -> Result<bool> {
    let mut statement = db
        .prepare("SELECT hash,bytes,length FROM resource_blob")
        .db()?;
    let mut rows = statement.query([]).db()?;
    while let Some(row) = rows.next().db()? {
        let data = row.get_ref(1).db()?.as_blob().map_err(|_| BAD)?;
        if data.len() as i64 != row.get::<_, i64>(2).db()?
            || format!("{:x}", Sha256::digest(data)) != row.get::<_, String>(0).db()?
        {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Each missing event or unnumbered statement ends a continuous reconstruction range.
pub(super) fn span(db: &Connection) -> Result<Value> {
    let head: i64 = db
        .query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
        .db()?;
    let mut gaps = crate::meetings::timeline::integrity::history(db)?.gaps;
    let earliest = gaps.first().copied().unwrap_or(0);
    let more = gaps.len() > 100;
    gaps.truncate(100);
    let mut events = db
        .prepare(
            "SELECT revision, recorded_ms FROM timeline_event
        WHERE revision>=? ORDER BY revision DESC LIMIT 100",
        )
        .db()?;
    let choices = events
        .query_map([earliest], |r| {
            Ok(json!({"revision":r.get::<_,i64>(0)?,"time":r.get::<_,i64>(1)?}))
        })
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    Ok(json!({"revision":head,"earliest":earliest,"gaps":gaps,"more":more,"points":choices}))
}

/// Anchor the operation to the revision displayed by the invoking window.
pub(super) fn version(db: &Connection, expected: i64) -> Result<()> {
    let head: i64 = db
        .query_row("SELECT head_revision FROM repository", [], |r| r.get(0))
        .db()?;
    if head != expected {
        return Err("stale_revision");
    }
    Ok(())
}

/// Reject crossing a known gap before producing any output file.
pub(super) fn within(db: &Connection, target: i64) -> Result<()> {
    let range = span(db)?;
    let first = range["earliest"].as_i64().ok_or(GAP)?;
    let last = range["revision"].as_i64().ok_or(GAP)?;
    if !(first..=last).contains(&target) {
        return Err(GAP);
    }
    Ok(())
}

/// Only numeric measurements and booleans can enter the exported diagnostic.
pub(super) fn report(db: &Connection) -> Value {
    let version = db
        .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
        .unwrap_or_default();
    let known = (1..=storage::LATEST).contains(&version)
        && clear(
            db,
            "SELECT application_id=1145918027 FROM pragma_application_id",
        );
    let integrity = clear(
        db,
        "SELECT NOT EXISTS(SELECT 1 FROM pragma_integrity_check WHERE integrity_check<>'ok')",
    );
    let foreign = clear(
        db,
        "SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
    );
    let unique = clear(
        db,
        "SELECT NOT EXISTS(SELECT 1 FROM occurrence WHERE original_key IS NOT NULL GROUP BY task_id,original_key HAVING count(*)>1)",
    );
    let links = clear(
        db,
        "SELECT NOT EXISTS (SELECT 1 FROM meeting_task t
        LEFT JOIN meeting m ON m.id=t.meeting_id LEFT JOIN task a ON a.id=t.task_id
        LEFT JOIN point p ON p.id=t.point_id AND p.meeting_id=t.meeting_id
        LEFT JOIN reply r ON r.id=t.reply_id AND r.point_id=t.point_id
        WHERE m.id IS NULL OR a.id IS NULL OR (t.point_id IS NOT NULL AND p.id IS NULL)
        OR (t.reply_id IS NOT NULL AND r.id IS NULL))",
    );
    let resources = bytes(db).unwrap_or(false)
        && clear(
            db,
            "SELECT NOT EXISTS(SELECT 1 FROM resource r LEFT JOIN resource_blob b USING(hash) WHERE b.hash IS NULL)",
        );
    let verified = known
        && integrity
        && foreign
        && unique
        && links
        && resources
        && storage::verify(db).is_ok();
    let revision = db
        .query_row("SELECT head_revision FROM repository", [], |r| {
            r.get::<_, i64>(0)
        })
        .ok();
    json!({"schema":version,"known":known,"integrity":integrity,"foreign":foreign,"unique":unique,
        "links":links,"resources":resources,"verified":verified,"revision":revision,"cacheRequired":false})
}

/// Use an exclusive file lease with read-only SQLite access even for damaged inputs.
pub(super) fn closed(path: &Path) -> Result<Value> {
    let file = LockedFile::open(path)?;
    let db = storage::open_db(file.path(), false)?;
    let data = report(&db);
    file.check()?;
    Ok(data)
}

/// Export only the exact allowlisted preview. Existing files are never replaced.
pub(super) fn export(path: &Path, report: &Value) -> Result<Value> {
    if !path
        .extension()
        .is_some_and(|v| v.eq_ignore_ascii_case("json"))
    {
        return Err("unsafe_path");
    }
    let mut stage =
        NamedTempFile::new_in(path.parent().ok_or("unsafe_path")?).map_err(|_| "recovery_io")?;
    stage
        .write_all(report.to_string().as_bytes())
        .map_err(|_| "recovery_io")?;
    stage.as_file().sync_all().map_err(|_| "recovery_io")?;
    stage
        .persist_noclobber(path)
        .map_err(|_| "destination_exists")?;
    Ok(Value::Bool(true))
}

/// Only integer measurements or missing observations, never renderer-provided labels.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Metrics {
    /// Navigation to picker readiness.
    startup_ms: Option<u32>,
    /// Input to next frame.
    typing_p95_ms: Option<u32>,
    /// Round trip for a revisioned write.
    save_p95_ms: Option<u32>,
    /// Local index lookup.
    search_p95_ms: Option<u32>,
    /// JavaScript heap, if available.
    heap_bytes: Option<u64>,
}

/// Return the structure separately. Only the exact numeric summary receives export authority.
pub(super) fn performance(
    db: &Connection,
    revision: i64,
    metrics: Metrics,
) -> Result<(Value, Value)> {
    version(db, revision)?;
    let mut summary = serde_json::to_value(metrics).map_err(|_| BAD)?;
    let counts:(i64,i64,i64)=db.query_row("SELECT (SELECT count(*) FROM task WHERE deleted=0),(SELECT count(*) FROM meeting),(SELECT count(*) FROM resource)",[],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).db()?;
    summary["tasks"] = json!(counts.0);
    summary["meetings"] = json!(counts.1);
    summary["resources"] = json!(counts.2);
    let names:String=db.query_row("SELECT json_group_array(name ORDER BY name) FROM sqlite_schema WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%'",[],|r|r.get(0)).db()?;
    let tables: Value = serde_json::from_str(&names).map_err(|_| BAD)?;
    Ok((
        summary.clone(),
        json!({"diagnostic":summary,"tables":tables}),
    ))
}
