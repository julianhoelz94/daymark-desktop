//! Private report definitions live beside saved workspaces, with the same protection.
use super::{Sessions, device};
use crate::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

/// No query text or executable expression is ever stored.
fn valid(item: &Value) -> bool {
    let allowed = [
        "name", "kind", "topic", "start", "end", "group", "sort", "until", "columns", "density",
        "theme",
    ];
    let Some(map) = item.as_object() else {
        return false;
    };
    map.len() == allowed.len()
        && allowed.iter().all(|k| {
            item[k]
                .as_str()
                .is_some_and(|s| s.len() <= 256 && !s.contains(char::is_control))
        })
}

impl Sessions {
    /// Validate both reads and writes. Reject overwriting a newer definition from another window.
    pub(super) fn reports(
        &mut self,
        label: &str,
        folder: &Path,
        change: Option<Value>,
    ) -> Result<Value> {
        let keys = self.draft_keys(label)?;
        let key = keys.as_ref();
        let suffix = key
            .map(|k| format!("-{:x}", Sha256::digest(k.recipient_hash("reports"))))
            .unwrap_or_default();
        let file = folder.join(format!("reports{suffix}.library"));
        let mut data = if file.try_exists().map_err(|_| "storage_error")? {
            device::load(&file, key, device::Record::Layout)?
        } else {
            json!({"version":0,"items":[]})
        };
        let items = data["items"].as_array().ok_or("preset_damaged")?;
        if !items.iter().all(valid) {
            return Err("preset_damaged");
        }
        if let Some(update) = change {
            if data["version"] != update["version"] {
                return Err("stale_revision");
            }
            let entries = update["items"].as_array().ok_or("invalid_request")?;
            if entries.len() > 32 || !entries.iter().all(valid) {
                return Err("invalid_request");
            }
            let version = data["version"]
                .as_u64()
                .and_then(|v| v.checked_add(1))
                .ok_or("preset_damaged")?;
            data = json!({"version":version,"items":entries});
            device::publish(
                &file,
                &device::encode(&file, &data, key, device::Record::Layout)?,
            )?;
        }
        Ok(data)
    }
}
