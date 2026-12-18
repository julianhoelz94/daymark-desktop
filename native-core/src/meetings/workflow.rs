//! One typed projection per workflow and one dispatch point for all checked writes.
use super::{planner, resources, sessionbook, taskflow, timebook, timeline, views};
use crate::Result;
use rusqlite::Transaction;
use serde_json::{Value, json};

/// Route only known namespaces. Domain functions validate each edit inside the same transaction.
pub(super) fn apply(db: &Transaction<'_>, feature: &str, edit: &Value) -> Result<Option<String>> {
    if !edit.is_object() {
        return Err("invalid_request");
    }
    match feature {
        "views" => views::apply(db, edit),
        "timebook" => timebook::apply(db, edit),
        "sessionbook" => sessionbook::apply(db, edit),
        "taskflow" => taskflow::apply(db, edit),
        "resources" => resources::apply(db, edit),
        "timeline" => timeline::apply(db, edit),
        "planner" => planner::apply(db, edit),
        _ => Err("unknown_command"),
    }
}

/// Read summaries under the same consistent snapshot as meetings and tasks.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    Ok(json!({
        "views":views::view(db)?,
        "timebook":timebook::view(db)?,
        "sessionbook":sessionbook::view(db)?,
        "taskflow":taskflow::view(db)?,
        "resources":resources::view(db)?,
        "timeline":timeline::view(db)?,
        "planner":planner::view(db)?,
    }))
}
