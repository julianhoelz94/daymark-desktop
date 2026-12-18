//! Repository-bound captures and one-step filing under the caller's write transaction.

use super::{records, request, resources, stored};
use crate::{DbResult, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Value, json};

/// Keep private text and record names out of diagnostics.
const INVALID: &str = "invalid_request";
/// An unavailable source and an already filed item are both unusable.
const MISSING: &str = "out_of_scope";
/// Only the displayed repository identity and a known command are shared by both edits.
const COMMON: &[&str] = &["kind", "repositoryId"];

/// Check the immutable identity the dialog saw before any receipt or change can be applied.
pub(super) fn guard(db: &Transaction<'_>, edit: &Value) -> Result<()> {
    let expected = request::id(&edit["repositoryId"])?;
    let matches: bool = db
        .query_row("SELECT repository_id=? FROM repository", [expected], |r| {
            r.get(0)
        })
        .db()?;
    if !matches {
        return Err("different_repository");
    }
    Ok(())
}

/// Verify the typed origin against a live record in an active topic at the instant of use.
fn origin(db: &Transaction<'_>, kind: &str, id: &str) -> Result<()> {
    let source = match kind {
        "meeting" => {
            "SELECT topic_id FROM meeting WHERE id=? AND NOT EXISTS(
            SELECT 1 FROM recycle r WHERE r.kind='meeting' AND r.id=meeting.id)"
        }
        "task" => "SELECT topic_id FROM task WHERE id=? AND deleted=0",
        "resource" => "SELECT topic_id FROM resource WHERE id=?",
        _ => return Err(INVALID),
    };
    let topic: String = db
        .query_row(source, [id], |r| r.get(0))
        .optional()
        .db()?
        .ok_or(MISSING)?;
    records::require_topic(db, &topic)
}

/// Preserve exact text, including line endings, Unicode and literal inline references.
fn capture(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    request::only(edit, COMMON, &["body", "originKind", "originId"])?;
    let body = edit["body"].as_str().ok_or(INVALID)?;
    if body.len() > 65_536 || body.contains('\0') || body.trim().is_empty() {
        return Err(INVALID);
    }
    request::text(&edit["body"])?;
    let (kind, source) = match (&edit["originKind"], &edit["originId"]) {
        (Value::Null, Value::Null) => (None, None),
        (Value::String(kind), id) => {
            let source = request::id(id)?;
            origin(db, kind, source)?;
            (Some(kind), Some(source))
        }
        _ => return Err(INVALID),
    };
    let id = records::new_id();
    db.execute(
        "INSERT INTO inbox(id,body,created_ms,origin_kind,origin_id)
        VALUES(?,?,CAST(unixepoch('subsec')*1000 AS INTEGER),?,?)",
        params![id, body, kind, source],
    )
    .db()?;
    Ok(id)
}

/// Shorten display metadata only. Notes and snippets retain the complete original bytes.
fn title(body: &str) -> String {
    let line = body.trim().lines().next().unwrap_or_default();
    let value: String = line
        .chars()
        .take(120)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let name = value.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if name.is_empty() {
        "…".into()
    } else {
        name.to_string()
    }
}

/// Use the ordinary library write path, including validation, hashing and deduplication.
fn snippet(db: &Transaction<'_>, topic: &str, body: &str) -> Result<String> {
    let edit = json!({"kind":"add","topicId":topic,"items":[{
        "kind":"snippet","title":title(body),"mime":"text/plain","payload":STANDARD.encode(body)
    }]});
    resources::apply(db, &edit)?.ok_or(INVALID)
}

/// A follow-up is either a meeting action or a non-structural reference to earlier work.
fn link(db: &Transaction<'_>, task: &str, kind: &str, source: &str) -> Result<()> {
    origin(db, kind, source)?;
    match kind {
        "meeting" => records::link(db, "action", task, source, None, None),
        "task" => db
            .execute(
                "INSERT INTO task_edge(task_id,follows_id) VALUES(?,?)",
                [task, source],
            )
            .db()
            .map(|_| ()),
        _ => Err(MISSING),
    }
}

/// The renderer supplies only the filing choice. Text and origin come from the stored item.
struct Item {
    /// Plain UTF-8 capture.
    body: String,
    /// Optional typed origin, retained even after the record goes away.
    kind: Option<String>,
    /// Stable source ID paired with the origin kind.
    source: Option<String>,
}

impl Item {
    /// Allocate the chosen destination and its dependencies, returning the navigable identity.
    fn create(
        &self,
        db: &Transaction<'_>,
        topic: &str,
        choice: &str,
    ) -> Result<(&'static str, String)> {
        match choice {
            "note" => {
                let id = records::capture(db, topic, &title(&self.body), None, None)?;
                db.execute("UPDATE meeting SET note=? WHERE id=?", [&self.body, &id])
                    .db()?;
                Ok(("meeting", id))
            }
            "resource" => Ok(("resource", snippet(db, topic, &self.body)?)),
            "task" | "follow" => {
                let action = request::Action {
                    title: &self.body,
                    planned: Default::default(),
                    due: None,
                };
                let id = records::task(db, topic, &action)?;
                if choice == "follow" {
                    link(
                        db,
                        &id,
                        self.kind.as_deref().ok_or(MISSING)?,
                        self.source.as_deref().ok_or(MISSING)?,
                    )?;
                }
                Ok(("task", id))
            }
            _ => Err(INVALID),
        }
    }
}

/// Mark exactly one pending item after all required records and relationships exist.
fn file(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    request::only(edit, COMMON, &["id", "topicId", "as"])?;
    let topic = request::id(&edit["topicId"])?;
    records::require_topic(db, topic)?;
    let id = request::id(&edit["id"])?;
    let item = db
        .query_row(
            "SELECT body,origin_kind,origin_id FROM inbox WHERE id=? AND filed_id IS NULL",
            [id],
            |r| {
                Ok(Item {
                    body: r.get(0)?,
                    kind: r.get(1)?,
                    source: r.get(2)?,
                })
            },
        )
        .optional()
        .db()?
        .ok_or(MISSING)?;
    let (kind, target) = item.create(db, topic, edit["as"].as_str().ok_or(INVALID)?)?;
    let count = db
        .execute(
            "UPDATE inbox SET filed_kind=?,filed_id=? WHERE id=? AND filed_id IS NULL",
            params![kind, target, id],
        )
        .db()?;
    if count != 1 {
        return Err(MISSING);
    }
    Ok(target)
}

/// Capture and filing use separate receipts, each covering one reversible action.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    match edit["kind"].as_str() {
        Some("capture") => capture(db, edit).map(Some),
        Some("file") => file(db, edit).map(Some),
        _ => Err(INVALID),
    }
}

/// Keep filed identities available for navigation and exact undo. Ties use stable item IDs.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    let items: String = db
        .query_row(
            "SELECT json_group_array(json_object(
        'id',id,'body',body,'createdMs',created_ms,'originKind',origin_kind,'originId',origin_id,
        'filedKind',filed_kind,'filedId',filed_id) ORDER BY created_ms DESC,id) FROM inbox",
            [],
            |r| r.get(0),
        )
        .db()?;
    Ok(json!({"items":stored(&items)?}))
}
