//! Structural edges are assigned exclusively to newly allocated task IDs.
//! A follow-up never participates in traversal, promotion or cascade operations.
use super::{INVALID, SCOPE, series};
use crate::{
    DbResult, Result,
    meetings::{records, request},
};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::Value;

/// Require a live task in a writable topic.
fn topic(db: &Transaction<'_>, task: &str) -> Result<String> {
    db.query_row(
        "SELECT t.topic_id FROM task t JOIN topic p ON p.id=t.topic_id
        WHERE t.id=? AND t.deleted=0 AND p.archived=0",
        [task],
        |row| row.get(0),
    )
    .optional()
    .db()?
    .ok_or(SCOPE)
}

/// A child or follow-up always receives a fresh identity, independent plan and priority.
pub(super) fn related(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let source = request::id(&edit["taskId"])?;
    let owner = topic(db, source)?;
    let (parent, follows) = match edit["relation"].as_str() {
        Some("child") => (Some(source), None),
        Some("follow") => (None, Some(source)),
        _ => return Err(INVALID),
    };
    let priority = edit["priority"]
        .as_i64()
        .filter(|n| (0..=3).contains(n))
        .ok_or(INVALID)?;
    let action = request::action(&edit["action"])?;
    if action.planned.len() > 366 {
        return Err(INVALID);
    }
    let task = records::task(db, &owner, &action)?;
    db.execute(
        "UPDATE task SET priority=? WHERE id=?",
        params![priority, task],
    )
    .db()?;
    db.execute(
        "INSERT INTO task_edge(task_id,parent_id,follows_id) VALUES(?,?,?)",
        params![task, parent, follows],
    )
    .db()?;
    Ok(Some(task))
}

/// Collapsing a task changes no statuses, plans or relationship IDs.
pub(super) fn visibility(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let task = request::id(&edit["taskId"])?;
    topic(db, task)?;
    let hidden = edit["hidden"].as_bool().ok_or(INVALID)?;
    let count = db
        .execute(
            "INSERT INTO task_edge(task_id,hidden) VALUES(?,?)
        ON CONFLICT(task_id) DO UPDATE SET hidden=excluded.hidden WHERE hidden<>excluded.hidden",
            params![task, hidden],
        )
        .db()?;
    Ok((count > 0).then(|| task.to_owned()))
}

/// Relevant descendants and the presence of recurring work in the review.
pub(super) struct Branch {
    /// Task identity sorted for stable review.
    pub id: String,
    /// Repeating descendants require a second, explicit choice before cascading deletion.
    pub repeats: bool,
}

/// Traverse through closed parents too. UNION deduplicates malformed cycles before checking them.
pub(super) fn descendants(
    db: &Transaction<'_>,
    parent: &str,
    deleting: bool,
) -> Result<Vec<Branch>> {
    let mut statement=db.prepare(
        "WITH RECURSIVE tree(child) AS (
           SELECT task_id FROM task_edge JOIN task ON id=task_id WHERE parent_id=?1 AND deleted=0
           UNION
           SELECT e.task_id FROM tree JOIN task_edge e ON e.parent_id=tree.child
           JOIN task ON id=e.task_id WHERE deleted=0
         )
         SELECT child,EXISTS(SELECT 1 FROM task_series WHERE task_id=child) FROM tree
         WHERE child=?1 OR ?2 OR EXISTS(
           SELECT 1 FROM occurrence o WHERE o.task_id=child AND o.status NOT IN ('completed','not_relevant')
           AND o.id NOT IN (SELECT occurrence_id FROM occurrence_skip))
         ORDER BY child LIMIT 10001"
    ).db()?;
    let rows = statement
        .query_map(params![parent, deleting], |row| {
            Ok(Branch {
                id: row.get(0)?,
                repeats: row.get(1)?,
            })
        })
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    if rows.len() > 10000 || rows.iter().any(|r| r.id == parent) {
        return Err(SCOPE);
    }
    Ok(rows)
}

/// Report whether the task itself was recycled. A live or historical occurrence keeps its parent identity.
pub(super) fn recycle(db: &Transaction<'_>, task: &str) -> Result<bool> {
    let rows = db
        .execute(
            "UPDATE task SET deleted=1 WHERE id=?1 AND (
        NOT EXISTS(SELECT 1 FROM task_series WHERE task_id=?1) OR
        NOT EXISTS(SELECT 1 FROM occurrence WHERE task_id=?1 AND id NOT IN
        (SELECT occurrence_id FROM occurrence_skip)))",
            [task],
        )
        .db()?;
    Ok(rows == 1)
}

/// Close existing open instances only. A repeating child resumes its own cadence.
pub(super) fn complete(db: &Transaction<'_>, branches: &[Branch], today: &str) -> Result<()> {
    for branch in branches {
        db.execute(
            "UPDATE occurrence SET status='completed' WHERE task_id=?
            AND status NOT IN ('completed','not_relevant')
            AND id NOT IN (SELECT occurrence_id FROM occurrence_skip)",
            [&branch.id],
        )
        .db()?;
        if branch.repeats {
            series::advance(db, &branch.id, today)?;
        }
    }
    Ok(())
}

/// Retire the reviewed subtree without deleting closed recurring history.
pub(super) fn delete(db: &Transaction<'_>, branches: &[Branch]) -> Result<()> {
    for branch in branches {
        if branch.repeats {
            series::end(db, &branch.id, true)?;
            db.execute(
                "UPDATE task_edge SET parent_id=NULL WHERE task_id=?",
                [&branch.id],
            )
            .db()?;
        }
        recycle(db, &branch.id)?;
    }
    Ok(())
}
