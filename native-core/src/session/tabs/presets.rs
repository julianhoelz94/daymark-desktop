//! Device-only named workspaces. A failed operation leaves the automatic layout and drafts alone.
use super::{Edit, Sessions, device, layout};
use crate::{Result, storage::Keys};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// Each slot has the same size ceiling as the automatic layout.
const LIMIT: usize = 8;
/// A damaged slot must never be treated as an empty one.
const DAMAGED: &str = "preset_damaged";

/// Bind an arrangement to its position as well as the outer device record's scope.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preset {
    /// Host-chosen number. Never derived from the display label.
    slot: usize,
    /// Exact, case-sensitive label.
    name: String,
    /// Validated tabs with empty form and image maps.
    layout: Value,
}

/// Reject hidden controls, misleading path syntax and bidirectional overrides.
fn forbidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '/' | '\\' | '\u{061c}' | '\u{200b}'..='\u{200f}' |
        '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

/// Keep labels unambiguous without silently trimming or merging distinct names.
fn valid(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && name.trim() == name
        && name.chars().count() <= 64
        && !name.contains(forbidden)
}

/// Rotate to a fresh set of encrypted slots when both recipients change. Opening and
/// recovery identities resolve the same files without placing a label or key in a path.
fn slots(folder: &Path, keys: Option<&Keys>) -> [PathBuf; LIMIT] {
    let mut prefix = String::from("workspace");
    if let Some(keys) = keys {
        let scope = folder.file_name().unwrap_or_default().to_string_lossy();
        prefix = format!(
            "workspace-{:x}",
            Sha256::digest(keys.recipient_hash(&scope))
        );
    }
    std::array::from_fn(|i| folder.join(format!("{prefix}-{i}.preset")))
}

/// Read every occupied slot under the current window binding before accepting any edit.
fn read(folder: &Path, paths: &[PathBuf; LIMIT], keys: Option<&Keys>) -> Result<Vec<Preset>> {
    let mut items = Vec::new();
    for (slot, path) in paths.iter().enumerate() {
        if path
            .symlink_metadata()
            .is_err_and(|e| e.kind() == ErrorKind::NotFound)
        {
            continue;
        }
        let value = device::load(path, keys, device::Record::Layout).map_err(|_| DAMAGED)?;
        let item: Preset = serde_json::from_value(value).map_err(|_| DAMAGED)?;
        if item.slot != slot
            || !valid(&item.name)
            || items.iter().any(|other: &Preset| other.name == item.name)
        {
            return Err(DAMAGED);
        }
        layout::validate(folder, &item.layout).map_err(|_| DAMAGED)?;
        items.push(item);
    }
    Ok(items)
}

/// Return only names during listing and after successful publication.
fn names(items: &[Preset]) -> Value {
    let mut names: Vec<_> = items.iter().map(|item| &item.name).collect();
    names.sort_unstable();
    json!({"items":names})
}

/// Existing names retain their physical slot, even when the collection is full.
fn save(
    folder: &Path,
    paths: &[PathBuf; LIMIT],
    keys: Option<&Keys>,
    mut items: Vec<Preset>,
    name: String,
    layout: Value,
) -> Result<Value> {
    layout::validate(folder, &layout)?;
    let slot = items
        .iter()
        .find(|item| item.name == name)
        .map(|item| item.slot)
        .or_else(|| (0..LIMIT).find(|slot| !items.iter().any(|item| item.slot == *slot)))
        .ok_or("preset_limit")?;
    let item = Preset { slot, name, layout };
    let path = &paths[slot];
    let bytes = device::encode(path, &json!(item), keys, device::Record::Layout)?;
    device::publish(path, &bytes)?;
    items.retain(|other| other.slot != slot);
    items.push(item);
    Ok(names(&items))
}

impl Sessions {
    /// Enforce ownership before disclosing even the device-local list of names.
    pub(super) fn presets(&mut self, label: &str, folder: &Path, action: Edit) -> Result<Value> {
        if !self.tabs.primary.contains(label) {
            return Err("repository_busy");
        }
        self.owner(label)?.connection(true)?;
        let keys = self.draft_keys(label)?;
        let keys = keys.as_ref();
        let paths = slots(folder, keys);
        let mut items = read(folder, &paths, keys)?;
        match action {
            Edit::Presets {} => Ok(names(&items)),
            Edit::SavePreset { name, layout } if valid(&name) => {
                save(folder, &paths, keys, items, name, layout)
            }
            Edit::LoadPreset { name } if valid(&name) => {
                let item = items
                    .iter()
                    .find(|item| item.name == name)
                    .ok_or("out_of_scope")?;
                Ok(json!({"layout":item.layout}))
            }
            Edit::DeletePreset { name } if valid(&name) => {
                let index = items
                    .iter()
                    .position(|item| item.name == name)
                    .ok_or("out_of_scope")?;
                let item = items.remove(index);
                std::fs::remove_file(&paths[item.slot]).map_err(|_| "storage_error")?;
                Ok(names(&items))
            }
            _ => Err("invalid_request"),
        }
    }
}
