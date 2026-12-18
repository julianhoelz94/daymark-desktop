//! Task relationships, explicit scope and recurring instances.
use crate::{Result, meetings::request};
use rusqlite::Transaction;
use serde_json::Value;

pub(super) mod calendar;
mod series;
mod transition;
mod tree;
pub(super) use transition::guard;

/// Unrecognized or inconsistent intent.
const INVALID: &str = "invalid_request";
/// A missing record, broken relationship or inactive instance.
const SCOPE: &str = "out_of_scope";

/// Apply a single checked intent inside the repository transaction.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let kind = edit["kind"].as_str().ok_or(INVALID)?;
    let fields: &[&str] = match kind {
        "related" => &["taskId", "action", "priority", "relation"],
        "visibility" => &["taskId", "hidden"],
        "start" => &["occurrenceId", "rule", "today"],
        "policy" => &["taskId", "missed", "today"],
        "sync" => &["taskId", "today"],
        "transition" => &[
            "occurrenceId",
            "target",
            "today",
            "scope",
            "children",
            "reviewed",
            "endSeries",
        ],
        _ => return Err(INVALID),
    };
    if edit
        .as_object()
        .ok_or(INVALID)?
        .keys()
        .any(|k| k != "kind" && !fields.contains(&k.as_str()))
    {
        return Err(INVALID);
    }
    let today = || request::day(&edit["today"]);
    match kind {
        "related" => tree::related(db, edit),
        "visibility" => tree::visibility(db, edit),
        "start" => series::start(db, edit, today()?),
        "policy" => series::policy(db, edit, today()?),
        "sync" => series::sync(db, request::id(&edit["taskId"])?, today()?),
        _ => transition::apply(db, edit, today()?),
    }
}

/// Return visible relationships and schedules, independent of presentation.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    use crate::DbResult;
    let raw: String = db.query_row(
        "SELECT json_object(
            'edges',json((SELECT json_group_array(json_object(
                'taskId',task_id,'parentId',parent_id,'followsId',follows_id,'hidden',json(iif(hidden,'true','false'))) ORDER BY task_edge.rowid)
                FROM task_edge JOIN task ON id=task_id WHERE deleted=0)),
            'series',json((SELECT json_group_array(json_object(
                'taskId',task_id,'rule',json(rule),'through',through_day,'ended',json(iif(ended,'true','false'))) ORDER BY task_series.rowid)
                FROM task_series JOIN task ON id=task_id WHERE deleted=0)))",
        [], |row| row.get(0)
    ).db()?;
    serde_json::from_str(&raw).map_err(|_| "corrupt")
}
