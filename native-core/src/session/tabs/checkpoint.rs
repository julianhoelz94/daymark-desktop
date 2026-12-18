//! Device-only draft checkpoints. No path, owner or repository identifier comes from a tab.
use crate::{Result, storage::Owner};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use uuid::Uuid;

/// Limit one draft before publication and before parsing a recovered file.
const LIMIT: u64 = 8 * 1024 * 1024;

/// Canonical location and both logical identities isolate files, copies and replacements.
pub(super) fn scope(owner: &Owner, folder: &Path) -> PathBuf {
    let (repo, history) = owner.identity();
    let mut hash = Sha256::new();
    hash.update(repo);
    hash.update(history);
    hash.update(owner.path().as_os_str().as_encoded_bytes());
    folder.join(format!("{:x}", hash.finalize()))
}

/// A draft filename must be exactly the canonical spelling of a random tab identifier.
pub(super) fn slot(folder: &Path, id: &str) -> Result<PathBuf> {
    let uuid = Uuid::parse_str(id).map_err(|_| "invalid_request")?;
    if uuid.to_string() != id || uuid.get_version_num() != 4 {
        return Err("invalid_request");
    }
    Ok(folder.join(format!("{id}.json")))
}

/// Deserialize for validation only. The original form values are returned verbatim.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct View {
    /// Unique instance of this tab, unrelated to a row ID.
    id: String,
    /// Current filter, selected record and reply.
    topic: String,
    /// Current record identifier.
    selected: String,
    /// Current reply in a meeting.
    reply: String,
    /// Stable detail view.
    view: String,
    /// Week calendar and visible editor location.
    calendar: Value,
    /// Selected control and scroll offsets.
    cursor: Value,
    /// Per-form baselines, edited text, receipt identities and staged images.
    drafts: Drafts,
}

/// Form values and their saved-state baselines are never interpreted as commands by this host.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Drafts {
    /// Pending forms keyed by form and owner.
    forms: BTreeMap<String, Form>,
    /// Staged PNGs keyed by the exact reply.
    images: BTreeMap<String, String>,
}

/// One in-progress form and an optional receipt for idempotent retry.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Form {
    /// Original saved values and the user's current entries.
    base: BTreeMap<String, String>,
    /// Local edited fields.
    fields: BTreeMap<String, String>,
    /// Retry after a lost response must keep the original intent.
    retry: Option<Receipt>,
}

/// Retry keys are generated before a commit.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    /// Original expected revision and replay identifier.
    expected_revision: u64,
    /// Original operation identity.
    mutation_id: String,
}

/// Reject an invalid receipt or form with fields outside the original set.
fn valid_form(form: &Form) -> bool {
    form.base.keys().eq(form.fields.keys())
        && form.retry.as_ref().is_none_or(|retry| {
            retry.expected_revision <= 9_007_199_254_740_991
                && Uuid::parse_str(&retry.mutation_id).is_ok()
        })
}

/// Check shape and scope before retaining input or passing a recovered view to a new document.
pub(super) fn validate(folder: &Path, view: &Value) -> Result<PathBuf> {
    let state: View = serde_json::from_value(view.clone()).map_err(|_| "invalid_request")?;
    if !matches!(
        state.view.as_str(),
        "meeting"
            | "action"
            | "new-meeting"
            | "new-task"
            | "week"
            | "board"
            | "today"
            | "month"
            | "goals"
            | "review"
    ) || [&state.topic, &state.reply, &state.selected]
        .iter()
        .any(|id| id.len() > 128)
        || !state.calendar.is_object()
        || !state.cursor.is_object()
        || !state.drafts.forms.values().all(valid_form)
        || state
            .drafts
            .images
            .values()
            .any(|image| image.len() > 1_398_104)
    {
        return Err("invalid_request");
    }
    slot(folder, &state.id)
}

/// Publish one complete device checkpoint only after flushing its private staging file.
pub(super) fn persist(
    file: &Path,
    view: &Value,
    keys: Option<&crate::storage::Keys>,
) -> Result<()> {
    let folder = file.parent().ok_or("storage_error")?;
    let data = serde_json::to_vec(view).map_err(|_| "invalid_request")?;
    if data.len() as u64 > LIMIT {
        return Err("draft_too_large");
    }
    let data = match keys {
        Some(k) => k.encrypt(&data)?,
        None => data,
    };
    fs::create_dir_all(folder).map_err(|_| "storage_error")?;
    let mut staged = NamedTempFile::new_in(folder).map_err(|_| "storage_error")?;
    staged
        .write_all(&data)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|_| "storage_error")?;
    staged.persist(file).map_err(|_| "storage_error")?;
    Ok(())
}

/// Read only regular, bounded files produced for this physical and logical owner.
pub(super) fn read(
    folder: &Path,
    file: &Path,
    keys: Option<&crate::storage::Keys>,
) -> Result<Value> {
    let bad = "draft_damaged";
    let metadata = file.symlink_metadata().map_err(|_| bad)?;
    if !metadata.is_file() || metadata.len() > LIMIT + 16384 {
        return Err(bad);
    }
    let bytes = fs::read(file).map_err(|_| bad)?;
    let bytes = match keys {
        Some(k) => k.decrypt(&bytes).map_err(|_| bad)?,
        None => bytes,
    };
    if bytes.len() as u64 > LIMIT {
        return Err(bad);
    }
    let view: Value = serde_json::from_slice(&bytes).map_err(|_| bad)?;
    if validate(folder, &view).as_deref() != Ok(file) {
        return Err(bad);
    }
    Ok(view)
}

/// Ignore abandoned staging files. An inaccessible draft folder must surface as an error.
pub(super) fn files(folder: &Path) -> Result<Vec<PathBuf>> {
    match fs::read_dir(folder) {
        Ok(entries) => entries
            .map(|entry| entry.map(|e| e.path()).map_err(|_| "storage_error"))
            .filter(|file| {
                !file
                    .as_ref()
                    .is_ok_and(|p| p.extension().is_none_or(|ext| ext != "json"))
            })
            .collect(),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("storage_error"),
    }
}
