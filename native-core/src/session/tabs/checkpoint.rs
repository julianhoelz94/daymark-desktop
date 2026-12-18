//! Device-only draft checkpoints. No path, owner or repository identifier comes from a tab.
use super::{device, metadata};
use crate::{Result, storage::Owner};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use uuid::Uuid;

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
    /// An optional split target in this repository.
    companion: Option<Value>,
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
    metadata::check(&state.cursor, &state.calendar, state.companion.as_ref())?;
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
    let bytes = device::encode(file, view, keys, device::Record::Draft)?;
    let folder = file.parent().ok_or("storage_error")?;
    inventory(folder, Some((file, bytes.len() as u64)))?;
    device::publish(file, &bytes)
}

/// Read only regular, bounded files produced for this physical and logical owner.
pub(super) fn read(
    folder: &Path,
    file: &Path,
    keys: Option<&crate::storage::Keys>,
) -> Result<Value> {
    let bad = "draft_damaged";
    let view = device::load(file, keys, device::Record::Draft)?;
    if validate(folder, &view).as_deref() != Ok(file) {
        return Err(bad);
    }
    Ok(view)
}

/// Ignore abandoned staging files. An inaccessible draft folder must surface as an error.
pub(super) fn files(folder: &Path) -> Result<Vec<PathBuf>> {
    inventory(folder, None)
}

/// Limit both recovery memory and total outstanding checkpoints in this file's profile.
/// On overwrite, count the new staged size instead of the slot's previous contents.
fn inventory(folder: &Path, replacement: Option<(&Path, u64)>) -> Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("storage_error"),
    };
    let mut total = replacement.map_or(0, |(_, size)| size);
    let mut paths = Vec::new();
    let slots = 128 - usize::from(replacement.is_some());
    for entry in entries {
        let path = entry.map_err(|_| "storage_error")?.path();
        if path.extension().is_none_or(|ext| ext != "json")
            || replacement.is_some_and(|(file, _)| file == path)
        {
            continue;
        }
        let size = path.symlink_metadata().map_err(|_| "storage_error")?.len();
        total = total.saturating_add(size);
        if paths.len() >= slots || total > 64 * 1024 * 1024 {
            return Err("draft_too_large");
        }
        paths.push(path);
    }
    Ok(paths)
}
