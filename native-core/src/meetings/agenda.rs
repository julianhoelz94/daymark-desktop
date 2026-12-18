//! Ordered local discussions. Identity checks always use the selected parent and record IDs.

use super::{
    records::{new_id, require_topic},
    request::{day, id, text},
};
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::Value;

/// Invalid nested data cannot carry paths or implicit record selectors.
const INVALID: &str = "invalid_request";
/// A missing record and an unrelated record have the same public error.
const SCOPE: &str = "out_of_scope";

/// Check an exact set of allowed field names before applying each edit.
pub(super) fn only(value: &Value, fields: &[&str]) -> Result<()> {
    let mut keys = value.as_object().ok_or(INVALID)?.keys();
    if keys.any(|key| !fields.contains(&key.as_str())) {
        return Err(INVALID);
    }
    Ok(())
}

/// Preserve user spacing, pasted indentation and line endings after a nonblank check.
fn content(value: &Value) -> Result<&str> {
    text(value)?;
    value.as_str().ok_or(INVALID)
}

/// Create a meeting without looking up any suggested content. The date supplies a
/// display title for quick keyboard capture when the caller supplied no title.
pub(super) fn create(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    only(edit, &["kind", "topicId", "title", "day", "point"])?;
    let topic = id(&edit["topicId"])?;
    let date = day(&edit["day"])?;
    let automatic = format!("{}.{}.{}", &date[8..], &date[5..7], &date[..4]);
    let title = edit
        .get("title")
        .map(text)
        .transpose()?
        .unwrap_or(&automatic);
    require_topic(db, topic)?;
    let meeting = new_id();
    db.execute(
        "INSERT INTO meeting(id,topic_id,title,day) VALUES(?,?,?,?)",
        [meeting.as_str(), topic, title, date],
    )
    .db()?;
    if let Some(point) = edit.get("point") {
        only(point, &["text", "reply"])?;
        let point_id = append(db, &meeting, content(&point["text"])?, None)?;
        if let Some(reply) = point.get("reply") {
            insert_reply(db, &point_id, content(reply)?)?;
        }
    }
    Ok(meeting)
}

/// Update independent meeting text. Clearing notes or decisions cannot change reply state.
fn writing(db: &Transaction<'_>, edit: &Value, decision: bool) -> Result<Option<String>> {
    only(edit, &["kind", "meetingId", "text"])?;
    let meeting = id(&edit["meetingId"])?;
    let value = edit["text"].as_str().ok_or(INVALID)?;
    let (read, write) = if decision {
        (
            "SELECT decision FROM meeting WHERE id=?",
            "UPDATE meeting SET decision=? WHERE id=?",
        )
    } else {
        (
            "SELECT note FROM meeting WHERE id=?",
            "UPDATE meeting SET note=? WHERE id=?",
        )
    };
    let before: String = db
        .query_row(read, [meeting], |row| row.get(0))
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if before == value {
        return Ok(None);
    }
    db.execute(write, [value, meeting]).db()?;
    Ok(Some(meeting.to_owned()))
}

/// Append in visible order and optionally reference existing work from any topic.
pub(super) fn append(
    db: &Transaction<'_>,
    meeting: &str,
    body: &str,
    target: Option<&str>,
) -> Result<String> {
    let point = new_id();
    let inserted = db
        .execute(
            "INSERT INTO point(id,meeting_id,text,position)
         SELECT ?,id,?,(SELECT COALESCE(max(position),0)+1 FROM point WHERE meeting_id=meeting.id)
         FROM meeting WHERE id=?",
            [point.as_str(), body, meeting],
        )
        .db()?;
    if inserted == 0 {
        return Err(SCOPE);
    }
    if let Some(task) = target {
        let linked = db
            .execute(
                "INSERT INTO meeting_task(id,kind,task_id,meeting_id,point_id)
             SELECT ?,'agenda',id,?,? FROM task WHERE id=? AND deleted=0",
                [&new_id(), meeting, &point, task],
            )
            .db()?;
        if linked == 0 {
            return Err(SCOPE);
        }
    }
    Ok(point)
}

/// Check point membership before changing either the question or its answers.
fn question(db: &Transaction<'_>, meeting: &str, point: &str) -> Result<String> {
    db.query_row(
        "SELECT text FROM point WHERE meeting_id=? AND id=?",
        [meeting, point],
        |row| row.get(0),
    )
    .optional()
    .db()?
    .ok_or(SCOPE)
}

/// A point can be renamed in place without reassigning its answers or links.
fn point(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let meeting = id(&edit["meetingId"])?;
    let body = content(&edit["text"])?;
    if let Some(value) = edit.get("pointId") {
        only(edit, &["kind", "meetingId", "pointId", "text"])?;
        let point = id(value)?;
        if question(db, meeting, point)? == body {
            return Ok(None);
        }
        db.execute("UPDATE point SET text=? WHERE id=?", [body, point])
            .db()?;
        Ok(Some(point.to_owned()))
    } else {
        only(edit, &["kind", "meetingId", "text", "agendaTaskId"])?;
        let task = edit.get("agendaTaskId").map(id).transpose()?;
        append(db, meeting, body, task).map(Some)
    }
}

/// Move one question to its adjacent position and keep its subtree intact.
/// Resolve ties from older repositories by row order before assigning dense positions.
fn move_point(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    only(edit, &["kind", "meetingId", "pointId", "direction"])?;
    let meeting = id(&edit["meetingId"])?;
    let point = id(&edit["pointId"])?;
    let mut statement = db
        .prepare("SELECT id FROM point WHERE meeting_id=? ORDER BY position,rowid")
        .db()?;
    let mut ids = statement
        .query_map([meeting], |row| row.get::<_, String>(0))
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    let at = ids.iter().position(|v| v == point).ok_or(SCOPE)?;
    let next = match edit["direction"].as_str() {
        Some("up") => at.saturating_sub(1),
        Some("down") => (at + 1).min(ids.len() - 1),
        _ => return Err(INVALID),
    };
    if next == at {
        return Ok(None);
    }
    ids.swap(at, next);
    for (index, target) in ids.iter().enumerate() {
        db.execute(
            "UPDATE point SET position=? WHERE id=?",
            rusqlite::params![index as i64 + 1, target],
        )
        .db()?;
    }
    Ok(Some(point.to_owned()))
}

/// Append an answer. Its row order stays stable when the point or response is edited.
fn insert_reply(db: &Transaction<'_>, point: &str, body: &str) -> Result<String> {
    let reply = new_id();
    db.execute(
        "INSERT INTO reply(id,point_id,text) VALUES(?,?,?)",
        [reply.as_str(), point, body],
    )
    .db()?;
    Ok(reply)
}

/// Require a complete chain from meeting to answer, including the point's ID.
fn reply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    only(edit, &["kind", "meetingId", "pointId", "replyId", "text"])?;
    let meeting = id(&edit["meetingId"])?;
    let point = id(&edit["pointId"])?;
    let body = content(&edit["text"])?;
    question(db, meeting, point)?;
    let Some(value) = edit.get("replyId") else {
        return insert_reply(db, point, body).map(Some);
    };
    let answer = id(value)?;
    let current: String = db
        .query_row(
            "SELECT text FROM reply WHERE id=? AND point_id=?
             AND NOT EXISTS(SELECT 1 FROM recycle r WHERE r.kind='reply' AND r.id=reply.id)",
            [answer, point],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if current == body {
        return Ok(None);
    }
    db.execute("UPDATE reply SET text=? WHERE id=?", [body, answer])
        .db()?;
    Ok(Some(answer.to_owned()))
}

/// Explicit removal restores the unanswered state when the final answer is gone.
/// Refuse to orphan a linked action or silently move it to a different source.
fn remove_reply(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    only(edit, &["kind", "meetingId", "pointId", "replyId"])?;
    let meeting = id(&edit["meetingId"])?;
    let point = id(&edit["pointId"])?;
    let answer = id(&edit["replyId"])?;
    question(db, meeting, point)?;
    let linked: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM meeting_task WHERE reply_id=reply.id)
         FROM reply WHERE point_id=? AND id=?
         AND NOT EXISTS(SELECT 1 FROM recycle r WHERE r.kind='reply' AND r.id=reply.id)",
            [point, answer],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if linked {
        return Err("reply_linked");
    }
    // Retain only the slot during recovery. Undo updates it in place, preserving order.
    // Always change the value so the journal records even a literal “Removed” answer.
    db.execute(
        "UPDATE reply SET text=CASE text WHEN 'Removed' THEN '[Removed]' ELSE 'Removed' END WHERE id=?",
        [answer],
    )
    .db()?;
    Ok(answer.to_owned())
}

/// Dispatch one nested edit inside the same transaction as the activity and receipt.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    match edit["kind"].as_str() {
        Some("create") => create(db, edit).map(Some),
        Some("note") => writing(db, edit, false),
        Some("decision") => writing(db, edit, true),
        Some("point") => point(db, edit),
        Some("movePoint") => move_point(db, edit),
        Some("reply") => reply(db, edit),
        Some("removeReply") => remove_reply(db, edit).map(Some),
        _ => Err(INVALID),
    }
}
