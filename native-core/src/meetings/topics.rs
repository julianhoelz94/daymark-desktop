//! Topic names, display order and archive state independent of immutable ownership IDs.
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// A single reversible edit to the topic with the specified identity.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Edit {
    /// Repository-local record key.
    topic_id: String,
    /// The one field to change.
    field: Field,
    /// Replacement value, validated for the selected field below.
    value: serde_json::Value,
}

/// Restrict editing to the properties defined by the topic model.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Field {
    /// Set a distinct visible name.
    Title,
    /// Select a six-digit sRGB color.
    Color,
    /// Hide or restore as a destination for new records.
    Archived,
    /// Move to an absolute, zero-based position.
    Position,
}

/// Fold every run of whitespace to one space for comparison only.
pub(crate) fn key(title: &str) -> String {
    title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Include archived names and compare Unicode lowercase across platforms.
pub(crate) fn unique(db: &Transaction<'_>, title: &str, except: &str) -> Result<()> {
    let name = key(title);
    let mut statement = db.prepare("SELECT title FROM topic WHERE id<>?").db()?;
    let rows = statement
        .query_map([except], |row| row.get::<_, String>(0))
        .db()?;
    for row in rows {
        if key(&row.db()?) == name {
            return Err("duplicate_topic");
        }
    }
    Ok(())
}

/// Rewrite only order values. Sparse rowids in upgraded files are permitted.
fn place(db: &Transaction<'_>, id: &str, index: usize) -> Result<bool> {
    let mut statement = db
        .prepare("SELECT id FROM topic ORDER BY position,rowid")
        .db()?;
    let mut ids = statement
        .query_map([], |row| row.get(0))
        .db()?
        .collect::<rusqlite::Result<Vec<String>>>()
        .db()?;
    let from = ids.iter().position(|v| v == id).ok_or("out_of_scope")?;
    if index >= ids.len() {
        return Err("invalid_request");
    }
    if index == from {
        return Ok(false);
    }
    let moved = ids.remove(from);
    ids.insert(index, moved);
    for (n, item) in ids.iter().enumerate() {
        db.execute(
            "UPDATE topic SET position=?1 WHERE id=?2 AND position<>?1",
            params![n as i64, item],
        )
        .db()?;
    }
    Ok(true)
}

/// Validate the complete replacement before changing any topic.
pub(super) fn apply(db: &Transaction<'_>, edit: &Edit) -> Result<Option<String>> {
    let id = edit.topic_id.as_str();
    let exists = db
        .query_row("SELECT 1 FROM topic WHERE id=?", [id], |_| Ok(()))
        .optional()
        .db()?;
    exists.ok_or("out_of_scope")?;
    let v = &edit.value;
    let changed = match edit.field {
        Field::Title => {
            let title = super::request::text(v)?;
            unique(db, title, id)?;
            db.execute(
                "UPDATE topic SET title=?1 WHERE id=?2 AND title<>?1",
                [title, id],
            )
            .db()?
                > 0
        }
        Field::Color => {
            let color = v.as_str().ok_or("invalid_request")?;
            if !color.starts_with('#')
                || color.len() != 7
                || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
            {
                return Err("invalid_request");
            }
            db.execute(
                "UPDATE topic SET color=?1 WHERE id=?2 AND color<>?1",
                [color, id],
            )
            .db()?
                > 0
        }
        Field::Archived => {
            let flag = v.as_bool().ok_or("invalid_request")?;
            db.execute(
                "UPDATE topic SET archived=?1 WHERE id=?2 AND archived<>?1",
                params![flag, id],
            )
            .db()?
                > 0
        }
        Field::Position => place(db, id, v.as_u64().ok_or("invalid_request")? as usize)?,
    };
    Ok(changed.then(|| id.to_owned()))
}
