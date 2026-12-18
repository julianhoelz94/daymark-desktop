//! Time-limited item recovery. Keep identity tombstones apart from snapshot retention.

use super::{CONFLICT, INVALID};
use crate::{DbResult, Result};
use rusqlite::{Transaction, params};
use serde_json::Value;

/// Days are elapsed 24-hour periods. A later policy change never shortens a promised window.
pub fn days(db: &Transaction<'_>) -> Result<i64> {
    db.query_row(
        "SELECT coalesce((SELECT days FROM recycle_policy WHERE id=1),30)",
        [],
        |r| r.get(0),
    )
    .db()
}

/// Use the repository identity for a policy edit, including a no-op on the default.
pub fn configure(db: &Transaction<'_>, value: i64) -> Result<Option<String>> {
    if !(1..=3650).contains(&value) {
        return Err(INVALID);
    }
    if value == days(db)? {
        return Ok(None);
    }
    db.execute(
        "INSERT INTO recycle_policy VALUES(1,?) ON CONFLICT(id) DO UPDATE SET days=excluded.days",
        [value],
    )
    .db()?;
    db.query_row("SELECT repository_id FROM repository", [], |row| row.get(0))
        .map(Some)
        .db()
}

/// Preserve meeting contents, all child identities, and every independently editable linked task.
pub fn delete(db: &Transaction<'_>, meeting: &str) -> Result<()> {
    let now = super::now(db)?;
    let count = db
        .execute(
            "INSERT INTO recycle(kind,id,revision,deleted_ms,expires_ms,name)
        SELECT 'meeting',m.id,head_revision+1,?1,?2,m.title FROM meeting m CROSS JOIN repository
        WHERE m.id=?3 ON CONFLICT DO NOTHING",
            params![now, now + days(db)? * 86_400_000, meeting],
        )
        .db()?;
    if count == 0 {
        return Err(CONFLICT);
    }
    Ok(())
}

/// Group generated occurrence skips and all other record removals with their initiating command.
pub fn observe(db: &Transaction<'_>, time: i64, operation: &str) -> Result<()> {
    if operation == "timeline.undo" {
        return Ok(());
    }
    db.execute(
        "WITH removals(kind,id,name) AS (
        SELECT 'task',latest->>'id',latest->>'title' FROM temp.timeline_stage WHERE entity='task'
          AND previous->>'deleted'=0 AND latest->>'deleted'=1
        UNION ALL
        SELECT 'occurrence',o.id,t.title FROM temp.timeline_stage s
          JOIN occurrence o ON o.id=s.latest->>'occurrence_id' JOIN task t ON t.id=o.task_id
          WHERE s.entity='occurrence_skip' AND s.previous IS NULL
        UNION ALL
        SELECT 'reply',previous->>'id',previous->>'text' FROM temp.timeline_stage
          WHERE entity='reply' AND ?3='agenda.removeReply'
    ) INSERT INTO recycle(kind,id,revision,deleted_ms,expires_ms,name)
        SELECT kind,id,head_revision,?1,?2,substr(name,1,160) FROM removals CROSS JOIN repository",
        params![time, time + days(db)? * 86_400_000, operation],
    )
    .db()?;
    Ok(())
}

/// Hide expired records at the cutoff even when the app was offline. One group can contain several items.
pub fn list(db: &Transaction<'_>) -> Result<Value> {
    let s:String=db.query_row("SELECT json_group_array(json_object(
        'kind',kind,'id',id,'revision',revision,'name',name,'deleted',deleted_ms,'expires',expires_ms)
        ORDER BY deleted_ms DESC,id) FROM recycle WHERE expires_ms>? AND name<>''",
        [super::now(db)?],|r|r.get(0)).db()?;
    serde_json::from_str(&s).map_err(|_| CONFLICT)
}

/// A rollback must not silently reconnect a deleted task, meeting or parent.
pub fn available(db: &Transaction<'_>, revision: i64) -> Result<bool> {
    let blocked: bool = db
        .query_row(
            "SELECT EXISTS(
        SELECT 1 FROM recycle r WHERE r.revision=?1 AND (
          r.expires_ms<=?2 OR r.name='' OR
          (r.kind='meeting' AND EXISTS(
              SELECT 1 FROM meeting_task l JOIN task t ON t.id=l.task_id
              WHERE l.meeting_id=r.id AND t.deleted=1)) OR
          (r.kind='task' AND EXISTS(
              SELECT 1 FROM task_edge e JOIN task p ON p.id=coalesce(e.parent_id,e.follows_id)
              WHERE e.task_id=r.id AND p.deleted=1 AND p.id NOT IN
              (SELECT id FROM recycle WHERE revision=?1 AND kind='task'))) OR
          (r.kind='occurrence' AND EXISTS(
              SELECT 1 FROM occurrence o JOIN task t ON o.task_id=t.id
              WHERE o.id=r.id AND t.deleted=1 AND t.id NOT IN
              (SELECT id FROM recycle WHERE revision=?1 AND kind='task')))
        )) OR EXISTS(
        SELECT 1 FROM timeline_delta d JOIN recycle r ON d.meeting_id=r.id
        WHERE d.revision=?1 AND r.kind='meeting' AND r.revision<>?1)
        OR EXISTS(
        SELECT 1 FROM timeline_delta d JOIN recycle r ON d.entity=r.kind
        AND coalesce(d.latest,d.previous)->>'id'=r.id
        WHERE d.revision=?1 AND r.kind IN ('task','reply') AND r.revision<>?1)",
            params![revision, super::now(db)?],
            |r| r.get(0),
        )
        .db()?;
    Ok(!blocked)
}

/// Retire live text after expiry while preserving keys for offline references and audit history.
/// Run after the user's change was recorded, so undo cannot restore expired content.
pub fn retire(db: &Transaction<'_>, time: i64) -> Result<()> {
    let mut query = db
        .prepare("UPDATE recycle SET name='' WHERE expires_ms<=? AND name<>'' RETURNING kind,id")
        .db()?;
    let entries = query
        .query_map([time], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    for (kind, id) in entries {
        match kind.as_str() {
            "meeting" => {
                db.execute(
                    "UPDATE meeting SET title='Removed',note='',decision='',day=NULL WHERE id=?",
                    [&id],
                )
                .db()?;
                db.execute("UPDATE point SET text='Removed' WHERE meeting_id=?", [&id])
                    .db()?;
                db.execute("UPDATE reply SET text='Removed' WHERE point_id IN (SELECT id FROM point WHERE meeting_id=?)",[&id]).db()?;
            }
            "task" => {
                db.execute(
                    "UPDATE task SET title='Removed' WHERE deleted=1 AND id=?",
                    [&id],
                )
                .db()?;
            }
            "reply" => {
                // Once recovery is closed the scrubbed position is no longer needed.
                db.execute("DELETE FROM reply WHERE id=?", [&id]).db()?;
            }
            _ => (), // Occurrences share the task's title.
        }
    }
    Ok(())
}
