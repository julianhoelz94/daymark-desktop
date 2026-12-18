//! One typed projection per workflow and one dispatch point for all checked writes.
use super::{inbox, planner, resources, sessionbook, taskflow, timebook, timeline, views};
use crate::Result;
use rusqlite::Transaction;
use serde_json::{Value, json};

/// Check a dialog's immutable destination before replaying or recording any private content.
pub(super) fn prepare(db: &Transaction<'_>, input: &mut Value) -> Result<()> {
    match input["feature"].as_str() {
        Some("inbox") => inbox::guard(db, &input["edit"])?,
        Some("timeline") if input["edit"].get("repositoryId").is_some() => {
            inbox::guard(db, &input["edit"])?
        }
        Some("resources") => input["edit"] = resources::receipt(&input["edit"])?,
        _ => {}
    }
    Ok(())
}

/// Route only known namespaces. Domain functions validate each edit inside the same transaction.
pub(super) fn apply(db: &Transaction<'_>, feature: &str, edit: &Value) -> Result<Option<String>> {
    if !edit.is_object() {
        return Err("invalid_request");
    }
    match feature {
        "inbox" => inbox::apply(db, edit),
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
pub(super) fn view(db: &Transaction<'_>, version: i64) -> Result<Value> {
    let mut result = json!({
        "views":views::view(db)?,
        "timebook":timebook::view(db)?,
        "sessionbook":sessionbook::view(db)?,
        "taskflow":taskflow::view(db)?,
        "resources":resources::view(db)?,
        "timeline":timeline::view(db)?,
        "planner":planner::view(db)?,
    });
    if version >= 5 {
        result["inbox"] = inbox::view(db)?;
    }
    Ok(result)
}
