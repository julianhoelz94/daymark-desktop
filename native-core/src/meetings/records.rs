//! Record changes within an existing transaction. No operation can commit independently.

use super::request::{Action, Image, Operation, Point};
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction, params};
use uuid::Uuid;

/// Missing records and inconsistent parent/child IDs have the same public error.
const SCOPE: &str = "out_of_scope";

/// Default colors cycle by topic count, including archived topics, independently of display order.
const TOPIC_COLORS: [&str; 7] = [
    "#007AFF", "#FF3B30", "#34C759", "#FFCC00", "#32ADE6", "#FF2D55", "#00A99D",
];

/// Allocate a fresh identity for each independent record, including relationships.
pub(super) fn new_id() -> String {
    Uuid::new_v4().to_string()
}

/// Require a topic in the current repository before creating a meeting or ordinary task.
pub(super) fn require_topic(db: &Transaction<'_>, topic: &str) -> Result<()> {
    db.query_row(
        "SELECT 1 FROM topic WHERE id=? AND archived=0",
        [topic],
        |_| Ok(()),
    )
    .optional()
    .db()?
    .ok_or(SCOPE)
}

/// Add a topic with an identity independent of its displayed name.
fn topic(db: &Transaction<'_>, title: &str) -> Result<String> {
    super::topics::unique(db, title, "")?;
    let id = new_id();
    let (position, count): (i64, i64) = db
        .query_row(
            "SELECT coalesce(max(position),0)+1,count(*) FROM topic",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .db()?;
    let count = usize::try_from(count).map_err(|_| "corrupt")?;
    let color = TOPIC_COLORS[count % TOPIC_COLORS.len()];
    db.execute(
        "INSERT INTO topic(id,title,position,color) VALUES(?,?,?,?)",
        params![id, title, position, color],
    )
    .db()?;
    Ok(id)
}

/// Create ordinary or linked work with a single independently scheduled occurrence.
pub(super) fn task(db: &Transaction<'_>, topic: &str, action: &Action<'_>) -> Result<String> {
    let task = new_id();
    let occurrence = new_id();
    db.execute(
        "INSERT INTO task(id,topic_id,title) VALUES(?,?,?)",
        [&task, topic, action.title],
    )
    .db()?;
    db.execute(
        "INSERT INTO occurrence(id,task_id,due_day) VALUES(?,?,?)",
        params![occurrence, task, action.due],
    )
    .db()?;
    for day in &action.planned {
        db.execute(
            "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)",
            [occurrence.as_str(), *day],
        )
        .db()?;
    }
    Ok(task)
}

/// Persist one relationship for navigation in both directions.
pub(super) fn link(
    db: &Transaction<'_>,
    kind: &str,
    task: &str,
    meeting: &str,
    point: Option<&str>,
    reply: Option<&str>,
) -> Result<()> {
    db.execute(
        "INSERT INTO meeting_task(id,kind,task_id,meeting_id,point_id,reply_id)
        VALUES(?,?,?,?,?,?)",
        params![new_id(), kind, task, meeting, point, reply],
    )
    .db()?;
    Ok(())
}

/// Save an optional discussion, returning its exact point and reply for an action link.
fn discussion(
    db: &Transaction<'_>,
    meeting: &str,
    point: Option<&Point<'_>>,
) -> Result<(Option<String>, Option<String>)> {
    let Some(note) = point else {
        return Ok((None, None));
    };
    let point_id = new_id();
    db.execute(
        "INSERT INTO point(id,meeting_id,text) VALUES(?,?,?)",
        [&point_id, meeting, note.text],
    )
    .db()?;
    if let Some(task) = note.agenda_task_id {
        link(db, "agenda", task, meeting, Some(&point_id), None)?;
    }
    let Some(text) = note.reply else {
        return Ok((Some(point_id), None));
    };
    let reply = new_id();
    db.execute(
        "INSERT INTO reply(id,point_id,text) VALUES(?,?,?)",
        [&reply, &point_id, text],
    )
    .db()?;
    Ok((Some(point_id), Some(reply)))
}

/// Validate external references before creating notes, agenda links and optional new work.
pub(super) fn capture(
    db: &Transaction<'_>,
    topic: &str,
    title: &str,
    point: Option<&Point<'_>>,
    action: Option<&Action<'_>>,
) -> Result<String> {
    require_topic(db, topic)?;
    if let Some(target) = point.and_then(|note| note.agenda_task_id) {
        db.query_row(
            "SELECT 1 FROM task WHERE id=? AND deleted=0",
            [target],
            |_| Ok(()),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    }
    let meeting = new_id();
    db.execute(
        "INSERT INTO meeting(id,topic_id,title) VALUES(?,?,?)",
        [&meeting, topic, title],
    )
    .db()?;
    let (point, reply) = discussion(db, &meeting, point)?;
    if let Some(details) = action {
        let task = task(db, topic, details)?;
        link(
            db,
            "action",
            &task,
            &meeting,
            point.as_deref(),
            reply.as_deref(),
        )?;
    }
    Ok(meeting)
}

/// Deduplicate identical bytes while giving each action a separate resource identity.
pub(super) fn attach(db: &Transaction<'_>, topic: &str, task: &str, image: &Image) -> Result<()> {
    let resource = new_id();
    db.execute(
        "INSERT INTO resource_blob(hash,bytes,length) VALUES(?1,?2,length(?2))
         ON CONFLICT(hash) DO NOTHING",
        params![image.hash, image.bytes],
    )
    .db()?;
    db.execute(
        "INSERT INTO resource(id,topic_id,title,hash) VALUES(?,?,'PNG',?)",
        [resource.as_str(), topic, &image.hash],
    )
    .db()?;
    db.execute(
        "INSERT INTO task_resource(task_id,resource_id) VALUES(?,?)",
        [task, &resource],
    )
    .db()?;
    Ok(())
}

/// Derive the point and topic from the selected reply, checking the complete parent chain.
fn from_reply(
    db: &Transaction<'_>,
    meeting: &str,
    reply: &str,
    action: &Action<'_>,
    image: Option<&Image>,
) -> Result<String> {
    let (topic, point): (String, String) = db
        .query_row(
            "SELECT m.topic_id, p.id FROM meeting m
         JOIN point p ON p.meeting_id=m.id JOIN reply r ON r.point_id=p.id
         WHERE m.id=? AND r.id=?
         AND NOT EXISTS(SELECT 1 FROM recycle b WHERE b.kind='reply' AND b.id=r.id)",
            [meeting, reply],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    require_topic(db, &topic)?;
    let task = task(db, &topic, action)?;
    link(db, "action", &task, meeting, Some(&point), Some(reply))?;
    if let Some(png) = image {
        attach(db, &topic, &task, png)?;
    }
    Ok(task)
}

/// Leave both the record and repository revision unchanged on a repeated title.
fn rename(db: &Transaction<'_>, meeting: &str, title: &str) -> Result<Option<String>> {
    let old: String = db
        .query_row("SELECT title FROM meeting WHERE id=?", [meeting], |row| {
            row.get(0)
        })
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if old == title {
        return Ok(None);
    }
    db.execute("UPDATE meeting SET title=? WHERE id=?", [title, meeting])
        .db()?;
    Ok(Some(meeting.to_owned()))
}

/// Move one existing assignment. Only a duplicate on this exact occurrence can merge.
fn reschedule(
    db: &Transaction<'_>,
    task: &str,
    occurrence: &str,
    from: &str,
    to: &str,
) -> Result<Option<String>> {
    let planned: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM planned_day WHERE occurrence_id=?1 AND day=?3)
         FROM occurrence WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM occurrence_skip WHERE occurrence_id=?1) AND task_id=?2 AND task_id IN (SELECT id FROM task WHERE deleted=0)",
            [occurrence, task, from],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    if !planned {
        return Err("missing_plan");
    }
    if from == to {
        return Ok(None);
    }
    db.execute(
        "DELETE FROM planned_day WHERE occurrence_id=? AND day=?",
        [occurrence, from],
    )
    .db()?;
    db.execute("INSERT INTO planned_day(occurrence_id,day) VALUES(?,?) ON CONFLICT(occurrence_id,day) DO NOTHING",[occurrence,to]).db()?;
    Ok(Some(occurrence.to_owned()))
}

/// Return the affected record for activity, or no record for an unchanged move or title.
pub(super) fn apply(db: &Transaction<'_>, operation: &Operation<'_>) -> Result<Option<String>> {
    match operation {
        Operation::Workflow { feature, edit } => super::workflow::apply(db, feature, edit),
        Operation::ManageTopic { edit } => super::topics::apply(db, edit),
        Operation::Agenda { edit } => super::agenda::apply(db, edit),
        Operation::Week { edit } => super::week::apply(db, edit),
        Operation::Topic { title } => topic(db, title).map(Some),
        Operation::Capture {
            topic_id,
            meeting,
            point,
            action,
        } => capture(db, topic_id, meeting, point.as_ref(), action.as_ref()).map(Some),
        Operation::AddAction {
            meeting_id,
            reply_id,
            action,
            image,
        } => from_reply(db, meeting_id, reply_id, action, image.as_ref()).map(Some),
        Operation::Task { topic_id, action } => {
            require_topic(db, topic_id)?;
            task(db, topic_id, action).map(Some)
        }
        Operation::Rename { meeting_id, title } => rename(db, meeting_id, title),
        Operation::Move {
            task_id,
            occurrence_id,
            from,
            to,
        } => reschedule(db, task_id, occurrence_id, from, to),
    }
}
