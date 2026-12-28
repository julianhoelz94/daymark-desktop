//! Export only committed data. The renderer never supplies a path or a file body.
mod records;
mod write;
use super::{Choice, Sessions};
use crate::{DbResult, Result, storage::Owner};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Malformed or out-of-scope requests never reach the filesystem.
const BAD: &str = "invalid_request";
/// Only the window that received this single-use proposal can publish it.
pub(super) struct Plan {
    /// Canonical native folder.
    folder: PathBuf,
    /// Host-generated destination.
    name: String,
    /// Scope and revision, verified again under a fresh transaction.
    scope: Scope,
    /// Native confirmation covers just this proposal.
    token: String,
    /// A change in protection requires another review.
    protected: bool,
}

/// Selection is independent of every display name.
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Scope {
    /// File being reviewed.
    repository_id: String,
    /// Committed head to export.
    revision: i64,
    /// Entire repository, topic or a specific record.
    kind: String,
    /// Stable identifier for a narrower selection.
    id: String,
}

/// A cancelled dialog never writes a file.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "camelCase")]
enum Request {
    /// Select a folder and review the exact scope.
    Plan {
        /// Selection from the active editor.
        scope: Scope,
    },
    /// Discard this window's proposal.
    Cancel {},
    /// Require both the one-use ticket and a native confirmation.
    Write {
        /// Capability from the most recent review.
        token: String,
    },
}

/// Reject a folder that moved or became a link after selection.
fn folder(path: &Path) -> Result<PathBuf> {
    let error = "unsafe_path";
    if !path.symlink_metadata().map_err(|_| error)?.is_dir() {
        return Err(error);
    }
    path.canonicalize().map_err(|_| error)
}

impl Plan {
    /// Preview size includes all original bytes plus a conservative estimate for the text views.
    fn inspect(&self, owner: &mut Owner) -> Result<Value> {
        let db = owner.connection(false)?.transaction().db()?;
        let data = records::collect(&db, &self.scope)?;
        let bytes: u64 = records::items(&data["resources"])
            .iter()
            .map(|r| r["size"].as_u64().unwrap_or_default())
            .sum();
        Ok(json!({"token":self.token,"protected":self.protected,
            "destination":self.folder.join(&self.name).to_string_lossy(),
            "bytes":bytes+serde_json::to_vec_pretty(&data).map_err(|_|BAD)?.len() as u64*3+2048,
            "omitted":data["omitted"],"external":data["external"].as_array().map(Vec::len)}))
    }

    /// Recheck native folder and protection before creating the first readable byte.
    fn publish(self, owner: &mut Owner) -> Result<Value> {
        if self.protected != owner.protected() || folder(&self.folder)? != self.folder {
            return Err("unsafe_path");
        }
        let db = owner.connection(false)?.transaction().db()?;
        let data = records::collect(&db, &self.scope)?;
        write::publish(&db, &self.folder, &self.name, data)
    }
}

impl Sessions {
    /// Consume every pending capability on the next export operation or window close.
    pub(super) fn portable(
        &mut self,
        label: &str,
        command: &Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let pending = self.exports.remove(label);
        let action: Request = serde_json::from_value(command.clone()).map_err(|_| BAD)?;
        match (action, choice) {
            (Request::Plan { scope }, Choice::File(path)) => {
                let owner = self.owner(label)?;
                let plan = Plan {
                    protected: owner.protected(),
                    folder: folder(path)?,
                    scope,
                    token: Uuid::new_v4().to_string(),
                    name: format!("Daymark-{}", Uuid::new_v4()),
                };
                let response = plan.inspect(owner)?;
                self.exports.insert(label.into(), plan);
                Ok(response)
            }
            (Request::Write { token }, Choice::Confirmed) => {
                let plan = pending
                    .filter(|p| p.token == token)
                    .ok_or("preview_required")?;
                plan.publish(self.owner(label)?)
            }
            (_, Choice::None) => Ok(Value::Null),
            _ => Err(BAD),
        }
    }
}
