//! Active owners and bounded metadata in the shared revision snapshot.
use super::{INVALID, MISSING, fields, id};
use crate::{DbResult, Result};
use rusqlite::Transaction;
use serde_json::{Value, json};

/// Target kind selects fixed SQL identifiers. Never interpolate caller-provided names.
pub(super) fn target(value: &Value) -> Result<(&str, &str, &str, &str)> {
    fields(value, &["kind", "id"])?;
    let key = id(&value["id"])?;
    match value["kind"].as_str() {
        Some("task") => Ok(("task", "task_resource", "task_id", key)),
        Some("meeting") => Ok(("meeting", "meeting_resource", "meeting_id", key)),
        Some("note") => Ok(("meeting", "note_resource", "meeting_id", key)),
        _ => Err(INVALID),
    }
}

/// A change affects one owner and one logical resource. Never detach other references or bytes.
pub(super) fn associate(
    db: &Transaction<'_>,
    value: &Value,
    resource: &str,
    link: bool,
) -> Result<usize> {
    let (owner, table, column, key) = target(value)?;
    let live = if owner == "task" {
        "AND record.deleted=0"
    } else {
        ""
    };
    let exists: bool = db
        .query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM {owner} record
        JOIN topic t ON t.id=record.topic_id
        WHERE t.archived=0 AND record.id=? {live}
        AND NOT EXISTS(SELECT 1 FROM recycle r WHERE r.kind='{owner}' AND r.id=record.id))"
            ),
            [key],
            |row| row.get(0),
        )
        .db()?;
    if !exists {
        return Err(MISSING);
    }
    let sql = if link {
        format!("INSERT INTO {table}({column},resource_id) VALUES(?,?) ON CONFLICT DO NOTHING")
    } else {
        format!("DELETE FROM {table} WHERE {column}=? AND resource_id=?")
    };
    db.execute(&sql, [key, resource]).db()
}

/// Legacy PNG and generated sample notes predate explicit format metadata.
const ITEMS:&str="SELECT r.id,r.topic_id,r.title,r.hash,b.length,
    coalesce(f.kind,CASE WHEN substr(b.bytes,1,8)=X'89504E470D0A1A0A' THEN 'image' ELSE 'snippet' END),
    coalesce(f.mime,CASE WHEN substr(b.bytes,1,8)=X'89504E470D0A1A0A' THEN 'image/png' ELSE 'text/plain' END),
    f.filename
    FROM resource r JOIN resource_blob b ON b.hash=r.hash
    LEFT JOIN resource_format f ON f.resource_id=r.id
    ORDER BY r.rowid LIMIT 10001";

/// Hide recycled meeting and task links without destroying their undo records.
const LINKS: &str = "WITH links AS (
        SELECT 'task' kind,task_id id,resource_id FROM task_resource
        JOIN task ON task.id=task_id WHERE task.deleted=0
        UNION ALL SELECT 'meeting',meeting_id,resource_id FROM meeting_resource
        UNION ALL SELECT 'note',meeting_id,resource_id FROM note_resource
    )
    SELECT kind,id,resource_id FROM links WHERE NOT EXISTS(
        SELECT 1 FROM recycle r WHERE r.id=links.id AND
        r.kind=CASE WHEN links.kind='note' THEN 'meeting' ELSE links.kind END)
    ORDER BY kind,id,resource_id LIMIT 50001";

/// Project only searchable metadata and relationships. Never silently omit a reference.
pub(in crate::meetings) fn view(db: &Transaction<'_>) -> Result<Value> {
    let items = db
        .prepare(ITEMS)
        .db()?
        .query_map([], |row| {
            Ok(
                json!({"id":row.get::<_,String>(0)?,"topicId":row.get::<_,String>(1)?,
            "title":row.get::<_,String>(2)?,"hash":row.get::<_,String>(3)?,
            "size":row.get::<_,i64>(4)?,"kind":row.get::<_,String>(5)?,
            "mime":row.get::<_,String>(6)?,"filename":row.get::<_,Option<String>>(7)?}),
            )
        })
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    let links = db
        .prepare(LINKS)
        .db()?
        .query_map([], |row| {
            Ok(
                json!({"kind":row.get::<_,String>(0)?,"id":row.get::<_,String>(1)?,
            "resourceId":row.get::<_,String>(2)?}),
            )
        })
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    if items.len() > 10000 || links.len() > 50000 {
        return Err(INVALID);
    }
    Ok(json!({"items":items,"links":links}))
}
