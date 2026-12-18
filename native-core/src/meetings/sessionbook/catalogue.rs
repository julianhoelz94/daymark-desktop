//! Ordered reusable questions. Later versions never rewrite accepted wording.

use super::{
    DbResult, INVALID, OptionalExtension, Result, SCOPE, Transaction, Value, append, id, json,
    meeting, new_id, only, text,
};
use rusqlite::params;

/// Bound the size of one item, including multiline guidance.
fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    let raw = value[key].as_str().ok_or(INVALID)?;
    if raw.len() > 16_384 || raw.contains('\0') {
        return Err(INVALID);
    }
    if key != "category" {
        text(&value[key])?;
    }
    Ok(raw)
}

/// Reject malformed catalogue entries individually without swallowing database failures.
fn entry(row: &rusqlite::Row<'_>) -> Option<Value> {
    let value = json!({
        "id":row.get::<_,String>(0).ok()?,
        "title":row.get::<_,String>(1).ok()?,
        "guidance":row.get::<_,String>(2).ok()?,
        "category":row.get::<_,String>(3).ok()?,
        "version":row.get::<_,i64>(4).ok()?,
        "archived":row.get::<_,bool>(5).ok()?,
    });
    id(&value["id"]).ok()?;
    for key in ["title", "guidance", "category"] {
        field(&value, key).ok()?;
    }
    Some(value)
}

/// Include the archive for review. Invalid entries stay isolated from valid neighbours.
pub(super) fn list(db: &Transaction<'_>) -> Result<Vec<Value>> {
    let mut statement=db.prepare(
        "SELECT id,title,guidance,category,version,archived FROM agenda_template ORDER BY archived,position,rowid"
    ).db()?;
    let mut rows = statement.query([]).db()?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next().db()? {
        if let Some(item) = entry(row) {
            entries.push(item);
        }
    }
    Ok(entries)
}

/// Look up the latest valid, active version by identity.
fn current(db: &Transaction<'_>, target: &str) -> Result<Value> {
    db.query_row(
        "SELECT id,title,guidance,category,version,archived FROM agenda_template WHERE id=? AND archived=0",
        [target],|r|Ok(entry(r))
    ).optional().db()?.flatten().ok_or(SCOPE)
}

/// Advance the wording version only when a field actually changed.
pub(super) fn put(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    only(
        edit,
        &["kind", "templateId", "title", "guidance", "category"],
    )?;
    let title = field(edit, "title")?;
    let guidance = field(edit, "guidance")?;
    let category = field(edit, "category")?;
    if let Some(value) = edit.get("templateId") {
        let target = id(value)?;
        let before = current(db, target)?;
        if ["title", "guidance", "category"]
            .iter()
            .all(|&key| before[key] == edit[key])
        {
            return Ok(None);
        }
        db.execute(
            "UPDATE agenda_template SET title=?,guidance=?,category=?,version=version+1 WHERE id=?",
            [title, guidance, category, target],
        )
        .db()?;
        return Ok(Some(target.to_owned()));
    }
    let target = new_id();
    db.execute(
        "INSERT INTO agenda_template(id,title,guidance,category,position)
        SELECT ?,?,?,?,coalesce(max(position),0)+1 FROM agenda_template",
        [target.as_str(), title, guidance, category],
    )
    .db()?;
    Ok(Some(target))
}

/// Archive instead of deleting a historic reference.
pub(super) fn archive(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    only(edit, &["kind", "templateId"])?;
    let target = id(&edit["templateId"])?;
    current(db, target)?;
    db.execute("UPDATE agenda_template SET archived=1 WHERE id=?", [target])
        .db()?;
    Ok(target.to_owned())
}

/// Move by visible neighbours, ignoring malformed and archived items.
pub(super) fn reorder(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    only(edit, &["kind", "templateId", "direction"])?;
    let target = id(&edit["templateId"])?;
    let mut active: Vec<_> = list(db)?
        .into_iter()
        .filter(|v| v["archived"] == false)
        .collect();
    let at = active.iter().position(|v| v["id"] == target).ok_or(SCOPE)?;
    let next = match edit["direction"].as_str() {
        Some("up") => at.saturating_sub(1),
        Some("down") => (at + 1).min(active.len() - 1),
        _ => return Err(INVALID),
    };
    if next == at {
        return Ok(None);
    }
    active.swap(at, next);
    for (index, item) in active.iter().enumerate() {
        db.execute(
            "UPDATE agenda_template SET position=? WHERE id=?",
            params![index as i64 + 1, id(&item["id"])?],
        )
        .db()?;
    }
    Ok(Some(target.to_owned()))
}

/// Resolve the exact open task within this meeting's topic at acceptance time.
fn task(db: &Transaction<'_>, meeting: &str, task: &str) -> Result<String> {
    let title:String=db.query_row(
        "SELECT t.title FROM task t JOIN meeting m ON m.topic_id=t.topic_id
         WHERE t.id=? AND m.id=? AND t.deleted=0 AND EXISTS(
         SELECT 1 FROM occurrence o WHERE o.task_id=t.id AND o.status NOT IN ('completed','not_relevant')
         AND NOT EXISTS(SELECT 1 FROM occurrence_skip s WHERE s.occurrence_id=o.id))",
        [task,meeting],|r|r.get(0)
    ).optional().db()?.ok_or(SCOPE)?;
    append(db, meeting, &title, Some(task))
}

/// Resolve one suggestion by stable identity. Never trust copied labels from the client.
pub(super) fn accept(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    let meeting = meeting(db, edit)?;
    if let Some(value) = edit.get("taskId") {
        only(edit, &["kind", "meetingId", "taskId"])?;
        return task(db, meeting, id(value)?);
    }
    only(edit, &["kind", "meetingId", "templateId"])?;
    let template = id(&edit["templateId"])?;
    let item = current(db, template)?;
    let point = append(db, meeting, field(&item, "title")?, None)?;
    db.execute(
        "INSERT INTO point_template(point_id,template_id,title,guidance,category,version)
        SELECT ?,id,title,guidance,category,version FROM agenda_template WHERE id=?",
        [&point, template],
    )
    .db()?;
    Ok(point)
}
