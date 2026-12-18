//! Carry forward an explicit subset, preserving a backward edge and a unique root per destination.

use super::{
    DbResult, INVALID, OptionalExtension, Result, SCOPE, SELECTION, Transaction, Value, append,
    create, id, json, meeting, only, text,
};

/// Require an available, open destination, or create it inside this same transaction.
fn destination(db: &Transaction<'_>, edit: &Value, source: &str) -> Result<String> {
    if let Some(new) = edit.get("create") {
        only(edit, &["kind", "meetingId", "points", "create"])?;
        only(new, &["topicId", "title", "day"])?;
        text(&new["title"])?;
        return create(db, new);
    }
    only(edit, &["kind", "meetingId", "points", "destinationId"])?;
    let target = id(&edit["destinationId"])?;
    let available: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM meeting m WHERE m.id=? AND m.id<>?
        AND NOT EXISTS(SELECT 1 FROM meeting_done d WHERE d.meeting_id=m.id)
        AND NOT EXISTS(SELECT 1 FROM recycle r WHERE r.kind='meeting' AND r.id=m.id))",
            [target, source],
            |r| r.get(0),
        )
        .db()?;
    if !available {
        return Err(SELECTION);
    }
    Ok(target.to_owned())
}

/// Use the same nonblank rule as the writer, including Unicode whitespace in legacy replies.
fn answered(db: &Transaction<'_>, point: &str) -> Result<bool> {
    let mut statement = db.prepare("SELECT text FROM reply WHERE point_id=? AND NOT EXISTS(SELECT 1 FROM recycle r WHERE r.kind='reply' AND r.id=reply.id)").db()?;
    let mut rows = statement.query([point]).db()?;
    while let Some(row) = rows.next().db()? {
        if text(&json!(row.get::<_, String>(0).db()?)).is_ok() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Reject a cycle to the original meeting and duplicate copies through other meetings.
fn root(db: &Transaction<'_>, point: &str, target: &str) -> Result<String> {
    let root: String = db
        .query_row(
            "SELECT COALESCE((SELECT root_id FROM point_origin WHERE point_id=?),?)",
            [point, point],
            |r| r.get(0),
        )
        .db()?;
    let duplicate: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM point WHERE id=?1 AND meeting_id=?2)
        OR EXISTS(SELECT 1 FROM point_origin WHERE root_id=?1 AND destination_id=?2)",
            [root.as_str(), target],
            |r| r.get(0),
        )
        .db()?;
    if duplicate {
        return Err(SELECTION);
    }
    Ok(root)
}

/// Retain the source and its replies. Only a new question and its provenance are written.
fn carry(db: &Transaction<'_>, source: &str, target: &str, item: &Value) -> Result<()> {
    only(item, &["pointId", "includeAnswered"])?;
    let point = id(&item["pointId"])?;
    let approved = item["includeAnswered"].as_bool().ok_or(INVALID)?;
    let question: String = db
        .query_row(
            "SELECT text FROM point WHERE meeting_id=? AND id=?",
            [source, point],
            |r| r.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if !approved && answered(db, point)? {
        return Err("answered_point");
    }
    let original = root(db, point, target)?;
    let next = append(db, target, &question, None)?;
    db.execute(
        "INSERT INTO point_origin(point_id,source_id,root_id,destination_id) VALUES(?,?,?,?)",
        [next.as_str(), point, &original, target],
    )
    .db()?;
    db.execute(
        "INSERT INTO point_template(point_id,template_id,title,guidance,category,version)
        SELECT ?,template_id,title,guidance,category,version FROM point_template WHERE point_id=?",
        [next.as_str(), point],
    )
    .db()?;
    Ok(())
}

/// Reject empty and oversized batches before creating a destination. A single failure aborts all.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    let items = edit["points"].as_array().ok_or(INVALID)?;
    if !(1..=256).contains(&items.len()) {
        return Err(SELECTION);
    }
    let source = meeting(db, edit)?;
    let target = destination(db, edit, source)?;
    for item in items {
        carry(db, source, &target, item)?;
    }
    Ok(target)
}
