//! A device-only arrangement of the primary window's ordered tabs.
use super::{checkpoint, device};
use crate::{Result, storage::Keys};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// This non-JSON extension keeps the layout out of the draft inventory and recovery leases.
const NAME: &str = "workspace.layout";

/// Only these fields are accepted. Use separate checkpoint files for uncommitted content.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    /// Version of the renderer's layout contract.
    version: u8,
    /// ID of the editing tab.
    active: String,
    /// Pinned tab IDs in display order.
    pinned: Vec<String>,
    /// Optional second pane, always a different tab.
    split: Option<String>,
    /// Exact tab order without form contents or resource bytes.
    tabs: Vec<Value>,
}

/// Verify all referenced controls point into this exact layout.
fn linked(layout: &Layout, ids: &HashSet<&str>) -> bool {
    let mut pinned = HashSet::new();
    ids.contains(layout.active.as_str())
        && layout
            .pinned
            .iter()
            .all(|id| ids.contains(id.as_str()) && pinned.insert(id))
        && layout
            .split
            .as_ref()
            .is_none_or(|id| id != &layout.active && ids.contains(id.as_str()))
}

/// Reuse draft view validation, but never store a second copy of unfinished content.
pub(super) fn validate(folder: &Path, value: &Value) -> Result<()> {
    let bad = "invalid_request";
    let layout: Layout = serde_json::from_value(value.clone()).map_err(|_| bad)?;
    if layout.version != 1 || !(1..=64).contains(&layout.tabs.len()) {
        return Err(bad);
    }
    let mut ids = HashSet::new();
    for tab in &layout.tabs {
        checkpoint::validate(folder, tab)?;
        if tab["drafts"] != json!({"forms":{},"images":{}})
            || !tab["calendar"]["anchor"].is_string()
            || !tab["calendar"]["workdays"].is_boolean()
            || !ids.insert(tab["id"].as_str().ok_or(bad)?)
        {
            return Err(bad);
        }
    }
    linked(&layout, &ids).then_some(()).ok_or(bad)
}

/// Reject a malformed arrangement before touching the previous checkpoint.
pub(super) fn save(folder: &Path, state: &Value, keys: Option<&Keys>) -> Result<()> {
    validate(folder, state)?;
    let path = folder.join(NAME);
    let bytes = device::encode(&path, state, keys, device::Record::Layout)?;
    device::publish(&path, &bytes)
}

/// Keep a navigable tab whose local text could not be recovered. Allocate it a new checkpoint
/// identity so that subsequent typing cannot overwrite the damaged file or block a clean close.
fn isolate(layout: &mut Value, damaged: &[PathBuf]) {
    let replacements = damaged
        .iter()
        .filter_map(|path| path.file_stem()?.to_str())
        .map(|id| (id, uuid::Uuid::new_v4().to_string()))
        .collect::<HashMap<_, _>>();
    let replace = |id: &mut Value| {
        if let Some(new) = id.as_str().and_then(|id| replacements.get(id)) {
            *id = json!(new);
        }
    };
    for key in ["active", "split"] {
        if let Some(id) = layout.get_mut(key) {
            replace(id);
        }
    }
    for id in layout["pinned"].as_array_mut().into_iter().flatten() {
        replace(id);
    }
    for tab in layout["tabs"].as_array_mut().into_iter().flatten() {
        replace(&mut tab["id"]);
    }
}

/// A failed or unsupported layout cannot suppress recovery of an independent draft.
pub(super) fn resume(
    folder: &Path,
    keys: Option<&Keys>,
    response: &mut Value,
    damaged: &[PathBuf],
) {
    response["layoutEnabled"] = json!(true);
    let path = folder.join(NAME);
    if path
        .symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        return;
    }
    let record = device::load(&path, keys, device::Record::Layout)
        .and_then(|value| validate(folder, &value).map(|()| value));
    match record {
        Ok(mut value) => {
            if !damaged.is_empty() {
                isolate(&mut value, damaged);
            }
            response["layout"] = value;
        }
        Err(_) => response["layoutDamaged"] = json!(true),
    }
}
