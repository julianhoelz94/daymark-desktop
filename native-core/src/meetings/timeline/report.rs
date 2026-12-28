//! Report-only projection. One row per change with all affected record IDs.
use crate::{DbResult, Result};
use rusqlite::Transaction;
use serde_json::{Value, json};

/// Dates are UTC days of the final transition to completed, independent of later plan moves.
pub(super) fn summary(db: &Transaction<'_>) -> Result<Value> {
    let serialized:String=db.query_row("SELECT json_object(
 'completed',json((SELECT json_group_object(id,day) FROM (
 SELECT d.occurrence_id id,date(MAX(e.recorded_ms)/1000,'unixepoch') day
 FROM timeline_delta d JOIN timeline_event e USING(revision)
 WHERE d.entity='occurrence' AND d.latest->>'status'='completed'
 AND d.previous->>'status' IS NOT 'completed' GROUP BY d.occurrence_id))),
 'focus',json((SELECT json_group_array(json_object('id',occurrence_id,'day',date(started,'unixepoch'),'seconds',stopped-started))
 FROM focus_session WHERE stopped IS NOT NULL)))",[],|row|row.get(0)).db()?;
    serde_json::from_str(&serialized).map_err(|_| "storage_error")
}

/// Fetch the selected page without serializing any private note or draft contents.
pub(super) fn activity(db: &Transaction<'_>, before: Option<i64>) -> Result<Value> {
    let mut events = super::review::events(db, before, None)?;
    let mut refs = db
        .prepare(
            "SELECT DISTINCT d.meeting_id,coalesce(o.task_id,
 CASE WHEN d.entity='task' THEN coalesce(d.latest,d.previous)->>'id'
 ELSE coalesce(d.latest,d.previous)->>'task_id' END),
 coalesce(d.latest,d.previous)->>'topic_id',coalesce(d.latest,d.previous)->>'id'
 FROM timeline_delta d LEFT JOIN occurrence o ON o.id=d.occurrence_id WHERE d.revision=?",
        )
        .db()?;
    for event in events.as_array_mut().unwrap() {
        let mut ids = std::collections::BTreeSet::new();
        let mut rows = refs.query([event["revision"].as_i64().unwrap()]).db()?;
        while let Some(row) = rows.next().db()? {
            for i in 0..4 {
                if let Some(id) = row.get::<_, Option<String>>(i).db()? {
                    ids.insert(id);
                }
            }
        }
        event["ids"] = json!(ids);
    }
    Ok(json!({"events":events}))
}
