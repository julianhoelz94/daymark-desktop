//! Revision-scoped history, meeting completion and selective local recovery.

mod bin;
pub(crate) mod integrity;
pub(crate) mod journal;
mod patch;
pub(crate) use patch::reverse_group;
mod report;
mod review;

use super::request;
use crate::{DbResult, Result};
use rusqlite::Transaction;
use serde::Deserialize;
use serde_json::{Value, json};

/// Do not expose a SQL error or any unrelated record in a conflict.
const CONFLICT: &str = "timeline_conflict";
/// Only exact action payloads are accepted.
const INVALID: &str = "invalid_request";

/// Read UTC milliseconds from SQLite, never from a renderer.
fn now(db: &Transaction<'_>) -> Result<i64> {
    db.query_row(
        "SELECT cast(unixepoch('subsec')*1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )
    .db()
}

/// Install the row journal and clear the previous transaction's temporary entries.
pub(crate) fn capture(db: &Transaction<'_>) -> Result<()> {
    journal::capture(db)
}

/// Publish the journal after the change receives its immutable revision.
pub(crate) fn record(db: &Transaction<'_>, input: &Value, target: &str) -> Result<()> {
    journal::record(db, input, target)
}

/// Inspect an existing version at a revision checked by the caller.
pub(super) fn review(db: &Transaction<'_>, query: &Value) -> Result<Value> {
    review::inspect(db, query)
}

/// Include only recent event headers. Historical document bodies stay outside receipts.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    let completed: String = db
        .query_row(
            "SELECT json_group_object(meeting_id,completed_ms) FROM meeting_done
        WHERE meeting_id NOT IN (SELECT id FROM recycle WHERE kind='meeting')",
            [],
            |r| r.get(0),
        )
        .db()?;
    Ok(json!({
        "days":bin::days(db)?,
        "bin":bin::list(db)?,
        "completed":serde_json::from_str::<Value>(&completed).map_err(|_|CONFLICT)?,
        "events":review::events(db,None,None)?
    }))
}

/// History operations carry only identifiers. Prior data is always loaded from storage.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Edit {
    /// Mark once without changing the editable content.
    Complete {
        /// Selected meeting.
        meeting_id: Value,
    },
    /// Move to the recycle bin without cascading into linked tasks.
    DeleteMeeting {
        /// Selected meeting.
        meeting_id: Value,
    },
    /// Set retention for future deletions only.
    Retention {
        /// Elapsed days to allow.
        days: i64,
    },
    /// Check every affected row and reverse the entire action.
    Undo {
        /// Optional Inbox destination checked by the workflow guard before receipt lookup.
        #[serde(rename = "repositoryId")]
        _repository_id: Option<String>,
        /// Existing action, including a possible group of changes.
        revision: i64,
    },
    /// Reapply selected text or meeting details after explicit comparison.
    Restore {
        /// History revision to inspect.
        revision: i64,
        /// Commit visible when the comparison opened.
        reviewed_at: i64,
        /// Choose the value before or after the selected revision.
        after: bool,
    },
}

/// Execute within the outer mutation receipt and immediate revision guard.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    match serde_json::from_value(edit.clone()).map_err(|_| INVALID)? {
        Edit::Complete { meeting_id } => {
            let id = request::id(&meeting_id)?;
            let changed=db.execute("INSERT INTO meeting_done SELECT id,?1 FROM meeting WHERE id=?2 ON CONFLICT DO NOTHING",
                rusqlite::params![now(db)?,id]).db()?;
            if !db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM meeting WHERE id=?)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )
                .db()?
            {
                return Err("out_of_scope");
            }
            Ok((changed != 0).then(|| id.to_string()))
        }
        Edit::DeleteMeeting { meeting_id } => {
            let id = request::id(&meeting_id)?;
            bin::delete(db, id)?;
            Ok(Some(id.to_string()))
        }
        Edit::Retention { days } => bin::configure(db, days),
        Edit::Undo { revision, .. } => patch::undo(db, revision),
        Edit::Restore {
            revision,
            reviewed_at,
            after,
        } => patch::restore(db, revision, reviewed_at, after),
    }
}
