//! Recheck the reviewed hierarchy and both scope decisions before committing one atomic transition.
use super::{INVALID, SCOPE, series, tree};
use crate::{DbResult, Result, meetings::request};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};

/// Resolved inside the same transaction as the checked write.
struct Instance {
    /// Task or series identity.
    task: String,
    /// Current stored status.
    status: String,
    /// A cadence exists, including ended series with retained history.
    repeats: bool,
}

/// Reject recycled records and previously removed occurrences.
fn load(db: &Transaction<'_>, id: &str) -> Result<Instance> {
    db.query_row(
        "SELECT o.task_id,o.status, s.task_id IS NOT NULL FROM occurrence o
        JOIN task t ON t.id=o.task_id LEFT JOIN task_series s ON s.task_id=o.task_id
        WHERE o.id=? AND t.deleted=0 AND o.id NOT IN (SELECT occurrence_id FROM occurrence_skip)",
        [id],
        |row| {
            Ok(Instance {
                task: row.get(0)?,
                status: row.get(1)?,
                repeats: row.get(2)?,
            })
        },
    )
    .optional()
    .db()?
    .ok_or(SCOPE)
}

/// Older direct writes must never bypass hierarchy or recurrence choices.
pub(in crate::meetings) fn guard(db: &Transaction<'_>, task: &str, deleting: bool) -> Result<()> {
    let series: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM task_series WHERE task_id=?)",
            [task],
            |row| row.get(0),
        )
        .db()?;
    if series || !tree::descendants(db, task, deleting)?.is_empty() {
        return Err(INVALID);
    }
    Ok(())
}

/// Recompute the review, including hidden descendants and their open/closed state.
fn cascade(
    db: &Transaction<'_>,
    edit: &Value,
    parent: &str,
    deleting: bool,
    today: &str,
) -> Result<()> {
    let children = tree::descendants(db, parent, deleting)?;
    let reviewed = children.iter().map(|b| &b.id).collect::<Vec<_>>();
    if edit["reviewed"] != json!(reviewed) {
        return Err("stale_revision");
    }
    if children.is_empty() {
        return Ok(());
    }
    match (deleting, edit["children"].as_str()) {
        (false, Some("parent")) => Ok(()),
        (false, Some("all")) => tree::complete(db, &children, today),
        (true, Some("promote")) => {
            db.execute(
                "UPDATE task_edge SET parent_id=NULL WHERE parent_id=? AND task_id IN
                (SELECT id FROM task WHERE deleted=0)",
                [parent],
            )
            .db()?;
            Ok(())
        }
        (true, Some("all")) => {
            let repeats = children
                .iter()
                .filter(|b| b.repeats)
                .map(|b| &b.id)
                .collect::<Vec<_>>();
            if !repeats.is_empty() && edit["endSeries"] != json!(repeats) {
                return Err(INVALID);
            }
            tree::delete(db, &children)
        }
        _ => Err(INVALID),
    }
}

/// Change one instance, preserving the key and previous plans even when recycled.
fn update(db: &Transaction<'_>, id: &str, target: &str, repeats: bool) -> Result<()> {
    if target != "delete" {
        db.execute("UPDATE occurrence SET status=? WHERE id=?", [target, id])
            .db()?;
    } else if repeats {
        db.execute("INSERT INTO occurrence_skip(occurrence_id) VALUES(?)", [id])
            .db()?;
    }
    Ok(())
}

/// Apply an explicit scope only to retirement or deletion. Completion always affects one instance.
fn end_scope(edit: &Value, instance: &Instance, target: &str) -> Result<bool> {
    let question = instance.repeats && matches!(target, "delete" | "not_relevant");
    match (question, edit.get("scope").and_then(Value::as_str)) {
        (false, None) | (true, Some("one")) => Ok(false),
        (true, Some("series")) => Ok(true),
        _ => Err(INVALID),
    }
}

/// A skip can leave an existing occurrence, a successor or closed history. Only retiring
/// the parent identity warrants a hierarchy decision. Reject stale, wider deletion intents.
fn remove(db: &Transaction<'_>, edit: &Value, task: &str, today: &str) -> Result<()> {
    if tree::recycle(db, task)? {
        return cascade(db, edit, task, true, today);
    }
    if edit.get("children").is_some() || edit.get("endSeries").is_some() {
        return Err(INVALID);
    }
    Ok(())
}

/// Apply a checked transition and any reviewed descendants as one reversible operation.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value, today: &str) -> Result<Option<String>> {
    let id = request::id(&edit["occurrenceId"])?;
    let target = edit["target"].as_str().ok_or(INVALID)?;
    let instance = load(db, id)?;
    let ending = end_scope(edit, &instance, target)?;
    if target == instance.status && !ending {
        return Ok(None);
    }
    let task = &instance.task;
    let deleting = target == "delete";
    match target {
        "completed" | "not_relevant" => cascade(db, edit, task, false, today)?,
        "todo" | "waiting" | "in_progress" | "delete" => {}
        _ => return Err(INVALID),
    }
    if ending {
        // Ending from a historical card must retain even that card's closed status and key.
        series::end(db, task, deleting)?;
    } else {
        update(db, id, target, instance.repeats)?;
        if instance.repeats && matches!(target, "completed" | "not_relevant" | "delete") {
            series::advance(db, task, today)?;
        }
    }
    if deleting {
        remove(db, edit, task, today)?;
    }
    Ok(Some(id.to_owned()))
}
