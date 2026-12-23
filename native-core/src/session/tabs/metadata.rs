//! Strict device view fields. Reject renderer paths, query strings and arbitrary extension data.
use crate::{Result, meetings::request};
use serde_json::Value;
use uuid::Uuid;

/// Check scroll offsets separately from text selection. Some web views report fractional offsets.
fn cursor_field(name: &str, value: &Value) -> Result<()> {
    let valid = match name {
        "field" | "writing" | "actionReply" => {
            if value.as_str().is_some_and(|s| s.len() > 256) {
                return Err("draft_too_large");
            }
            value
                .as_str()
                .is_some_and(|s| !s.contains(char::is_control))
        }
        "start" | "end" => value.as_u64().is_some_and(|n| n <= 8 * 1024 * 1024),
        "direction" => matches!(value.as_str(), Some("forward" | "backward" | "none")),
        "archived" => value.is_boolean(),
        "fieldTop" | "pageTop" | "gridLeft" | "paneTop" | "documentTop" | "asideTop"
        | "gridTop" => value.as_f64().is_some_and(|n| n.abs() <= 100_000_000.0),
        _ => false,
    };
    valid.then_some(()).ok_or("invalid_request")
}

/// Older draft checkpoints lack some calendar fields. Validate each supplied field.
fn calendar_field(name: &str, value: &Value) -> bool {
    match name {
        "anchor" => value == "" || request::day(value).is_ok(),
        "card" => request::day(value).is_ok(),
        "occurrence" => value.as_str().is_some_and(|id| id.len() <= 128),
        "workdays" | "showClosed" | "showHidden" => value.is_boolean(),
        "monthZoom" => matches!(value.as_u64(), Some(1..=3)),
        _ => false,
    }
}

/// A split target is an ID in this repository. Only the editor may resolve the reference.
fn companion(target: &Value) -> bool {
    target.as_object().is_some_and(|obj| obj.len() == 2)
        && matches!(
            target["kind"].as_str(),
            Some("resource" | "point" | "reply" | "occurrence" | "topic")
        )
        && target["id"]
            .as_str()
            .is_some_and(|id| Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id))
}

/// Validate portable cursor values without accepting navigation commands or arbitrary objects.
pub(super) fn check(cursor: &Value, calendar: &Value, reference: Option<&Value>) -> Result<()> {
    let bad = "invalid_request";
    for (name, value) in cursor.as_object().ok_or(bad)? {
        cursor_field(name, value)?;
    }
    let dates = calendar.as_object().ok_or(bad)?;
    if !dates
        .iter()
        .all(|(name, value)| calendar_field(name, value))
        || reference.is_some_and(|target| !companion(target))
    {
        return Err(bad);
    }
    Ok(())
}
