//! Persist only goals, links and optional estimates. Every view reads the same live occurrences.
use super::{
    records::new_id,
    request::{id, text},
};
use crate::{DbResult, Result};
use rusqlite::Transaction;
use serde::Deserialize;
use serde_json::Value;

/// Each editor operation has exactly one shape. IDs are checked before use as SQL parameters.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Edit {
    /// Add a goal independent of topic selection.
    Create {
        /// Plain-text goal name.
        title: Value,
    },
    /// Discard a goal and just its membership rows.
    Remove {
        /// Exact local goal.
        goal_id: Value,
    },
    /// Change one contribution without replacing other links.
    Link {
        /// Goal being edited.
        goal_id: Value,
        /// Task contributing all its occurrences.
        task_id: Value,
        /// Desired membership, independent of previous state.
        linked: bool,
    },
    /// Set an estimate in minutes or explicitly clear it.
    Estimate {
        /// Existing task.
        task_id: Value,
        /// Integer including zero, or null for unknown.
        minutes: Value,
    },
}

/// Reject valid UUIDs belonging to another repository, including recycled records.
fn local<'a>(db: &Transaction<'_>, value: &'a Value, goal: bool) -> Result<&'a str> {
    let key = id(value)?;
    let query = if goal {
        "SELECT EXISTS(SELECT 1 FROM goal WHERE id=?)"
    } else {
        "SELECT EXISTS(SELECT 1 FROM task WHERE id=? AND deleted=0)"
    };
    let found: bool = db.query_row(query, [key], |row| row.get(0)).db()?;
    found.then_some(key).ok_or("out_of_scope")
}

/// A missing estimate is different from a zero-minute action. Avoid history on unchanged values.
fn estimate(db: &Transaction<'_>, task: &str, amount: &Value) -> Result<usize> {
    if amount.is_null() {
        return db
            .execute("DELETE FROM task_estimate WHERE task_id=?", [task])
            .db();
    }
    let minutes = amount
        .as_i64()
        .filter(|x| (0..=1440).contains(x))
        .ok_or("invalid_request")?;
    db.execute(
        "INSERT INTO task_estimate(task_id,minutes) VALUES(?1,?2)
        ON CONFLICT(task_id) DO UPDATE SET minutes=?2 WHERE minutes<>?2",
        rusqlite::params![task, minutes],
    )
    .db()
}

/// Apply a validated operation in the caller's receipt and revision transaction.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let parsed = serde_json::from_value(edit.clone()).map_err(|_| "invalid_request")?;
    let (key, changed) = match parsed {
        Edit::Create { title } => {
            let title = text(&title)?;
            if title.chars().count() > 160 || title.contains('\0') {
                return Err("invalid_request");
            }
            let key = new_id();
            db.execute(
                "INSERT INTO goal(id,title) VALUES(?,?)",
                [key.as_str(), title],
            )
            .db()?;
            return Ok(Some(key));
        }
        Edit::Remove { goal_id } => {
            let goal = local(db, &goal_id, true)?;
            let changed = db.execute("DELETE FROM goal WHERE id=?", [goal]).db()?;
            (goal.to_owned(), changed)
        }
        Edit::Link {
            goal_id,
            task_id,
            linked,
        } => {
            let goal = local(db, &goal_id, true)?;
            let task = local(db, &task_id, false)?;
            let sql = if linked {
                "INSERT INTO goal_task(goal_id,task_id) VALUES(?,?) ON CONFLICT DO NOTHING"
            } else {
                "DELETE FROM goal_task WHERE goal_id=? AND task_id=?"
            };
            (goal.to_owned(), db.execute(sql, [goal, task]).db()?)
        }
        Edit::Estimate { task_id, minutes } => {
            let task = local(db, &task_id, false)?;
            (task.to_owned(), estimate(db, task, &minutes)?)
        }
    };
    Ok((changed > 0).then_some(key))
}

/// Return compact metadata once per task. Keep soft-deleted links for recovery, outside live totals.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    let serialized: String = db
        .query_row(
            "SELECT json_object(
   'goals',json((SELECT json_group_array(json_object(
     'id',g.id,'title',g.title,'tasks',json((SELECT json_group_array(l.task_id ORDER BY l.task_id)
       FROM goal_task l JOIN task t ON t.id=l.task_id WHERE l.goal_id=g.id AND t.deleted=0))
   ) ORDER BY g.rowid) FROM goal g)),
   'estimates',json((SELECT json_group_object(e.task_id,e.minutes ORDER BY e.task_id)
     FROM task_estimate e JOIN task t ON t.id=e.task_id WHERE t.deleted=0))
 )",
            [],
            |row| row.get(0),
        )
        .db()?;
    serde_json::from_str(&serialized).map_err(|_| "storage_error")
}
