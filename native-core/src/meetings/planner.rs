//! Reassign a finite set of plans or unlink one exact meeting relationship.
//! The caller owns the write transaction, revision, receipt and grouped history.

use super::request::{day, id};
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// Upper bound on assignments per gesture and write, also published to the renderer.
const LIMIT: usize = 500;
/// Invalid field, shape or repeated assignment.
const INVALID: &str = "invalid_request";
/// A reference must resolve within the currently bound repository.
const SCOPE: &str = "out_of_scope";
/// An occurrence may be assigned to more than one day.
type Plans<'a> = BTreeSet<(&'a str, &'a str)>;

/// Only offer this operation where the host has registered the workflow.
pub(super) fn view(_db: &Transaction<'_>) -> Result<Value> {
    Ok(json!({"limit":LIMIT}))
}

/// All keys, even null link components, must be present. Reject unknown fields.
fn exact(input: &Value, keys: &[&str]) -> Result<()> {
    let map = input.as_object().ok_or(INVALID)?;
    if map.len() != keys.len() || !keys.iter().all(|key| map.contains_key(*key)) {
        return Err(INVALID);
    }
    Ok(())
}

/// Verify task ownership and the specific planned assignment. A deadline alone is never movable.
fn validate(db: &Transaction<'_>, task: &str, occurrence: &str, from: &str) -> Result<()> {
    let planned: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM planned_day WHERE occurrence_id=?1 AND day=?3)
         FROM occurrence o JOIN task t ON t.id=o.task_id
         WHERE o.id=?1 AND t.id=?2 AND t.deleted=0
          AND NOT EXISTS(SELECT 1 FROM occurrence_skip WHERE occurrence_id=?1)",
            [occurrence, task, from],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if !planned {
        return Err("missing_plan");
    }
    Ok(())
}

/// Resolve all assignments against the original snapshot before the first deletion.
/// Subtracting the intersection preserves both overlapping moves and swaps.
fn move_plans(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    exact(edit, &["kind", "destinations"])?;
    let moves = edit["destinations"]
        .as_array()
        .filter(|items| (1..=LIMIT).contains(&items.len()))
        .ok_or(INVALID)?;
    let mut before = Plans::new();
    let mut after = Plans::new();
    for item in moves {
        exact(item, &["taskId", "occurrenceId", "from", "to"])?;
        let occurrence = id(&item["occurrenceId"])?;
        let from = day(&item["from"])?;
        let to = day(&item["to"])?;
        if !before.insert((occurrence, from)) {
            return Err(INVALID);
        }
        validate(db, id(&item["taskId"])?, occurrence, from)?;
        after.insert((occurrence, to));
    }
    let mut affected = None;
    for &(occurrence, date) in before.difference(&after) {
        db.execute(
            "DELETE FROM planned_day WHERE occurrence_id=? AND day=?",
            [occurrence, date],
        )
        .db()?;
        affected.get_or_insert_with(|| occurrence.to_owned());
    }
    for &(occurrence, date) in after.difference(&before) {
        db.execute(
            "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)
          ON CONFLICT(occurrence_id,day) DO NOTHING",
            [occurrence, date],
        )
        .db()?;
    }
    Ok(affected)
}

/// Accept a null relationship component only when explicitly supplied.
fn component(value: &Value) -> Result<Option<&str>> {
    match value {
        Value::Null => Ok(None),
        other => id(other).map(Some),
    }
}

/// Remove only the reviewed tuple. SQL IS checks null components without treating them as wildcards.
fn unlink(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    exact(
        edit,
        &[
            "kind",
            "relation",
            "meetingId",
            "taskId",
            "pointId",
            "replyId",
        ],
    )?;
    let kind = edit["relation"]
        .as_str()
        .filter(|k| matches!(*k, "action" | "agenda"))
        .ok_or(INVALID)?;
    let task = id(&edit["taskId"])?;
    let meeting = id(&edit["meetingId"])?;
    let point = component(&edit["pointId"])?;
    let reply = component(&edit["replyId"])?;
    let changed = db
        .execute(
            "DELETE FROM meeting_task WHERE task_id=?1 AND meeting_id=?2 AND kind=?3
          AND point_id IS ?4 AND reply_id IS ?5
          AND EXISTS(SELECT 1 FROM task WHERE id=?1 AND deleted=0)
          AND NOT EXISTS(SELECT 1 FROM recycle WHERE kind='meeting' AND id=?2)
          AND NOT EXISTS(SELECT 1 FROM recycle WHERE kind='reply' AND id=?5)",
            params![task, meeting, kind, point, reply],
        )
        .db()?;
    if changed != 1 {
        return Err(SCOPE);
    }
    Ok(Some(task.to_owned()))
}

/// Resolve the requested mutation without inferring any relationship from display text.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    match edit["kind"].as_str() {
        Some("move") => move_plans(db, edit),
        Some("unlink") => unlink(db, edit),
        _ => Err(INVALID),
    }
}
