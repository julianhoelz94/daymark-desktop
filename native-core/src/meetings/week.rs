//! Apply one field at a time. Never infer a deadline from a plan or rewrite another occurrence.

use super::{records, request, taskflow};
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::Value;

/// Malformed edits cannot echo untrusted input.
const INVALID: &str = "invalid_request";
/// A stale or unrelated identity cannot be distinguished from an absent record.
const SCOPE: &str = "out_of_scope";

/// Require the exact four nested fields, including an explicit null for clearing a deadline.
/// A candidate image must pass validation before comparison with a prior receipt.
pub(super) fn receipt(edit: &Value) -> Result<Value> {
    let fields = edit.as_object().ok_or(INVALID)?;
    if fields.len() != 4 || !fields.contains_key("value") {
        return Err(INVALID);
    }
    request::id(&edit["taskId"])?;
    request::id(&edit["occurrenceId"])?;
    let field = edit["field"].as_str().ok_or(INVALID)?;
    let mut stored = edit.clone();
    if field == "attach" {
        stored["value"] = Value::String(request::image(&edit["value"])?.hash);
    }
    Ok(stored)
}

/// A task may have a single pasted image in the offline pilot. Use the existing blob store.
fn attach(db: &Transaction<'_>, task: &str, topic: &str, value: &Value) -> Result<usize> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM task_resource tr JOIN resource r ON r.id=tr.resource_id
             LEFT JOIN resource_format f ON f.resource_id=r.id JOIN resource_blob b ON b.hash=r.hash
             WHERE task_id=? AND (f.mime='image/png' OR f.resource_id IS NULL)
             AND substr(b.bytes,1,8)=X'89504E470D0A1A0A')",
            [task],
            |row| row.get(0),
        )
        .db()?;
    if exists {
        return Err("image_exists");
    }
    records::attach(db, topic, task, &request::image(value)?)?;
    Ok(1)
}

/// Unlink only the attachment reviewed by the user. Other tasks may refer to the same bytes.
fn detach(db: &Transaction<'_>, task: &str, value: &Value) -> Result<usize> {
    let hash = value.as_str().ok_or(INVALID)?;
    let changed = db
        .execute(
            "DELETE FROM task_resource WHERE rowid=(
             SELECT tr.rowid FROM task_resource tr JOIN resource r ON r.id=tr.resource_id
             LEFT JOIN resource_format f ON f.resource_id=r.id JOIN resource_blob b ON b.hash=r.hash
             WHERE tr.task_id=? AND r.hash=? AND (f.mime='image/png' OR f.resource_id IS NULL)
             AND substr(b.bytes,1,8)=X'89504E470D0A1A0A' ORDER BY tr.rowid LIMIT 1)",
            [task, hash],
        )
        .db()?;
    if changed == 0 {
        return Err(SCOPE);
    }
    Ok(changed)
}

/// Return the rows affected by a single change to an individual occurrence.
fn schedule(db: &Transaction<'_>, id: &str, field: &str, value: &Value) -> Result<usize> {
    match field {
        "plan" => db.execute(
            "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)
             ON CONFLICT(occurrence_id,day) DO NOTHING",
            [id, request::day(value)?],
        ),
        "unplan" => db.execute(
            "DELETE FROM planned_day WHERE occurrence_id=? AND day=?",
            [id, request::day(value)?],
        ),
        "deadline" => {
            let due = if value.is_null() {
                None
            } else {
                Some(request::day(value)?)
            };
            db.execute(
                "UPDATE occurrence SET due_day=?1 WHERE id=?2 AND due_day IS NOT ?1",
                params![due, id],
            )
        }
        "status" => {
            let status = value.as_str().ok_or(INVALID)?;
            if !matches!(
                status,
                "todo" | "in_progress" | "waiting" | "completed" | "not_relevant"
            ) {
                return Err(INVALID);
            }
            db.execute(
                "UPDATE occurrence SET status=?1 WHERE id=?2 AND status<>?1",
                [status, id],
            )
        }
        _ => return Err(INVALID),
    }
    .db()
}

/// Enforce ownership before every change. Task-level flags and the soft-delete marker apply
/// to the whole task. Occurrence-level changes retain their own activity target.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let task = request::id(&edit["taskId"])?;
    let occurrence = request::id(&edit["occurrenceId"])?;
    let topic: String = db
        .query_row(
            "SELECT t.topic_id FROM task t JOIN occurrence o ON o.task_id=t.id
         WHERE t.id=? AND o.id=? AND t.deleted=0 AND o.id NOT IN (SELECT occurrence_id FROM occurrence_skip)",
            [task, occurrence],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    let value = &edit["value"];
    let field = edit["field"].as_str().ok_or(INVALID)?;
    if field == "delete"
        || (field == "status" && matches!(value.as_str(), Some("completed" | "not_relevant")))
    {
        taskflow::guard(db, task, field == "delete")?;
    }
    let rows = match field {
        "focus" => db
            .execute(
                "UPDATE task SET focus=?1 WHERE id=?2 AND focus<>?1",
                params![value.as_bool().ok_or(INVALID)?, task],
            )
            .db()?,
        "priority" => {
            let rank = value
                .as_i64()
                .filter(|n| (0..=3).contains(n))
                .ok_or(INVALID)?;
            db.execute(
                "UPDATE task SET priority=?1 WHERE id=?2 AND priority<>?1",
                params![rank, task],
            )
            .db()?
        }
        "delete" if value == true => db
            .execute("UPDATE task SET deleted=1 WHERE id=?", [task])
            .db()?,
        "attach" => attach(db, task, &topic, value)?,
        "detach" => detach(db, task, value)?,
        field => {
            let rows = schedule(db, occurrence, field, value)?;
            return Ok((rows > 0).then(|| occurrence.to_owned()));
        }
    };
    Ok((rows > 0).then(|| task.to_owned()))
}
