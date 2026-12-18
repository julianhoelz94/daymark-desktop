//! User-authorized resources from this window's repository only.
use super::{Choice, Sessions};
use crate::{Result, meetings::resources};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::{io::Write, path::Path};
use tempfile::NamedTempFile;

/// Stage beside the requested destination and never replace an existing file.
fn export(path: &Path, record: Value) -> Result<Value> {
    let bytes = STANDARD
        .decode(record["payload"].as_str().ok_or("invalid_request")?)
        .map_err(|_| "storage_error")?;
    let mut stage =
        NamedTempFile::new_in(path.parent().ok_or("unsafe_path")?).map_err(|_| "storage_error")?;
    stage.write_all(&bytes).map_err(|_| "storage_error")?;
    stage.as_file().sync_all().map_err(|_| "storage_error")?;
    stage.persist_noclobber(path).map_err(|_| "unsafe_path")?;
    Ok(Value::Bool(true))
}

impl Sessions {
    /// Resolve verified resources only through the current owner.
    pub(super) fn attachment(
        &mut self,
        label: &str,
        kind: &str,
        command: &Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let db = self.owner(label)?.connection(false)?;
        match (kind, choice) {
            ("resource", _) => resources::read(db, command, false),
            ("openBookmark", Choice::Confirmed) => resources::read(db, command, true),
            ("saveResource", Choice::File(path)) => {
                export(path, resources::read(db, command, false)?)
            }
            ("saveResource", _) => Ok(Value::Bool(false)),
            _ => Ok(Value::Null),
        }
    }
}
