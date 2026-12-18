//! Versioned device state. Both record types use the same host-chosen scope and protection.
use crate::{Result, storage::Keys};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use tempfile::NamedTempFile;

/// Layouts have no draft contents, so they can be bounded more tightly.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Record {
    /// One draft and its cursor, including any staged PNG.
    Draft,
    /// Arrangement of the primary window's ordered tabs.
    Layout,
}

impl Record {
    /// Maximum serialized length including the scope and version, before encryption.
    fn limit(self) -> usize {
        match self {
            Self::Draft => 8 * 1024 * 1024,
            Self::Layout => 256 * 1024,
        }
    }
}

/// Metadata outside the payload is validated before passing content back to a document.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    /// Format version of this device record.
    version: u8,
    /// Host-derived repository and path digest.
    scope: String,
    /// Layout or single-tab draft.
    data: Value,
}

/// The device directory is always a hexadecimal digest derived by the owner.
fn scope(file: &Path) -> Result<&str> {
    file.parent()
        .and_then(Path::file_name)
        .and_then(|name| name.to_str())
        .ok_or("storage_error")
}

/// Flush a private staging file and publish with one same-directory rename.
pub(super) fn publish(file: &Path, data: &[u8]) -> Result<()> {
    let folder = file.parent().ok_or("storage_error")?;
    fs::create_dir_all(folder).map_err(|_| "storage_error")?;
    let mut staged = NamedTempFile::new_in(folder).map_err(|_| "storage_error")?;
    staged
        .write_all(data)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|_| "storage_error")?;
    staged.persist(file).map_err(|_| "storage_error")?;
    Ok(())
}

/// Never materialize plaintext from a protected repository in a staging file.
pub(super) fn encode(
    file: &Path,
    data: &Value,
    keys: Option<&Keys>,
    kind: Record,
) -> Result<Vec<u8>> {
    let record = json!({"version":1,"scope":scope(file)?,"data":data});
    let bytes = serde_json::to_vec(&record).map_err(|_| "invalid_request")?;
    if bytes.len() > kind.limit() {
        return Err("draft_too_large");
    }
    match keys {
        Some(keys) => keys.encrypt(&bytes),
        None => Ok(bytes),
    }
}

/// Never follow a final symlink or trust a file to stay small between stat and read.
fn bytes(file: &Path, limit: usize) -> Result<Vec<u8>> {
    let bad = "draft_damaged";
    let info = file.symlink_metadata().map_err(|_| bad)?;
    if !info.is_file() || info.len() > limit as u64 {
        return Err(bad);
    }
    let mut data = Vec::new();
    fs::File::open(file)
        .and_then(|f| f.take(limit as u64 + 1).read_to_end(&mut data))
        .map_err(|_| bad)?;
    (data.len() <= limit).then_some(data).ok_or(bad)
}

/// Open only validated scoped metadata. Legacy drafts predate the envelope and must still pass
/// the filename, view and form checks in the checkpoint reader.
pub(super) fn load(file: &Path, keys: Option<&Keys>, kind: Record) -> Result<Value> {
    let limit = kind.limit();
    let bad = "draft_damaged";
    let data = bytes(file, limit + 16_384)?;
    let data = match keys {
        Some(keys) => keys.decrypt(&data).map_err(|_| bad)?,
        None => data,
    };
    if data.len() > limit {
        return Err(bad);
    }
    let value: Value = serde_json::from_slice(&data).map_err(|_| bad)?;
    if kind == Record::Draft && value.get("version").is_none() {
        return Ok(value);
    }
    let record: Envelope = serde_json::from_value(value).map_err(|_| bad)?;
    if record.version != 1 || record.scope != scope(file)? {
        return Err(bad);
    }
    Ok(record.data)
}

/// Only the documented capture bindings may be selected.
fn shortcut(value: &str) -> bool {
    matches!(value, "space" | "j" | "y")
}

/// Store one nonsecret device preference independently of any repository's layout.
pub(super) fn set_shortcut(folder: &Path, value: &str) -> Result<()> {
    if !shortcut(value) {
        return Err("invalid_request");
    }
    publish(&folder.join("capture-shortcut"), value.as_bytes())
}

/// Ignore missing or corrupt preferences without blocking draft recovery.
pub(super) fn get_shortcut(folder: &Path) -> Option<String> {
    let bytes = bytes(&folder.join("capture-shortcut"), 5).ok()?;
    String::from_utf8(bytes).ok().filter(|s| shortcut(s))
}
