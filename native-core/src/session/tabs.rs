//! Scope every view, checkpoint and change notification to the invoking window's file.
mod checkpoint;
mod device;
mod layout;
mod metadata;
mod presets;
mod reports;

use super::Sessions;
use crate::{DbResult, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Only the host chooses a native recipient and the local draft directory.
#[derive(Default)]
pub(super) struct Tabs {
    /// Device-private location, set at startup by the host.
    pub(super) folder: Option<PathBuf>,
    /// Each durable tab has at most one active editor.
    held: HashMap<PathBuf, String>,
    /// Pending transfers contain no repository snapshots.
    incoming: HashMap<String, Vec<Value>>,
    /// The window from which a tab was originally detached.
    parents: HashMap<String, String>,
    /// Only the first window opened on a file controls its layout.
    primary: HashSet<String>,
    /// Recover abandoned drafts just once per window binding.
    started: HashSet<String>,
}

/// A single damaged checkpoint must never eclipse independently recoverable views.
#[derive(Default)]
struct Recovery {
    /// Validated drafts leased to this window.
    views: Vec<Value>,
    /// Unclaimed slots reserved for inspection. Never disclose their paths to the renderer.
    damaged: Vec<PathBuf>,
}

/// The UI can request only changes within its current host binding.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Edit {
    /// Read changes after the last rendered revision.
    Check {
        /// Last acknowledged head.
        revision: u64,
    },
    /// Save a navigation-only arrangement for the primary window.
    Layout {
        /// Ordered tab identities, selection, split and pins.
        layout: Value,
    },
    /// List this primary window's saved workspace names.
    Presets {},
    /// Retrieve or atomically replace device-local report definitions.
    Reports {
        /// Version and the complete reviewed list, omitted for a read.
        change: Option<Value>,
    },
    /// Save a new named arrangement or update the exact matching label.
    SavePreset {
        /// Device-only display label, never a path.
        name: String,
        /// Same navigation-only contract as the automatic layout.
        layout: Value,
    },
    /// Retrieve a saved layout without changing any checkpoints.
    LoadPreset {
        /// Exact saved label.
        name: String,
    },
    /// Remove one saved arrangement, retaining any open editors and their drafts.
    DeletePreset {
        /// Exact saved label.
        name: String,
    },
    /// Read or change one whitelisted, account-independent keyboard preference.
    Shortcut {
        /// Omit the selection for a read.
        value: Option<String>,
    },
    /// Publish one tab's current draft after input settles.
    Save {
        /// Only the current local editor.
        view: Value,
    },
    /// Acknowledge successful save or explicit discard of one tab.
    Clear {
        /// Canonical tab UUID.
        id: String,
    },
    /// Start a transfer to a new host-created window.
    Detach {
        /// Editor and cursor to transfer.
        view: Value,
    },
    /// Deliver only to the same-file parent chosen at detachment.
    Return {
        /// Detached editor to reunite.
        view: Value,
    },
    /// Allow a native close after all draft checkpoints succeeded.
    Leave {},
}

/// Reject extra fields, including renderer-provided recipient labels or paths.
fn edit(value: &Value) -> Result<Edit> {
    serde_json::from_value(value.clone()).map_err(|_| "invalid_request")
}

impl Tabs {
    /// Block takeover of a live or as-yet-unreviewed checkpoint by another window.
    fn authorized(&self, label: &str, path: &Path) -> Result<()> {
        match self.held.get(path) {
            Some(known) if known == label => Ok(()),
            None if path
                .symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
            {
                Ok(())
            }
            _ => Err("repository_busy"),
        }
    }

    /// Recover orphaned checkpoints without disturbing another open window or an in-flight transfer.
    fn recover(
        &mut self,
        label: &str,
        folder: &Path,
        keys: Option<&crate::storage::Keys>,
    ) -> Result<Recovery> {
        let mut recovered = Recovery::default();
        if self.started.contains(label) {
            return Ok(recovered);
        }
        let mut files = Vec::new();
        for path in checkpoint::files(folder)? {
            if self.held.contains_key(&path) {
                continue;
            }
            match checkpoint::read(folder, &path, keys) {
                Ok(view) => {
                    recovered.views.push(view);
                    files.push(path);
                }
                Err("draft_damaged") => recovered.damaged.push(path),
                Err(error) => return Err(error),
            }
        }
        for file in files {
            self.held.insert(file, label.to_owned());
        }
        self.started.insert(label.to_owned());
        Ok(recovered)
    }

    /// Hand off ownership only after the sender has saved its latest draft.
    fn deliver(&mut self, label: &str, recipient: &str, folder: &Path, view: Value) -> Result<()> {
        let path = checkpoint::validate(folder, &view)?;
        self.authorized(label, &path)?;
        if let Some(owner) = self.held.get_mut(&path) {
            *owner = recipient.into();
        }
        self.incoming
            .entry(recipient.into())
            .or_default()
            .push(view);
        Ok(())
    }
}

impl Sessions {
    /// Set the private draft root. No user files are created during application startup.
    pub fn set_draft_folder(&mut self, folder: PathBuf) {
        self.tabs.folder = Some(folder);
    }

    /// Release subscriptions and editor leases, preserving acknowledged drafts on disk.
    pub(super) fn close_tabs(&mut self, label: &str) {
        self.tabs.held.retain(|_, owner| owner != label);
        self.tabs
            .parents
            .retain(|child, parent| child != label && parent != label);
        self.tabs.incoming.remove(label);
        self.tabs.started.remove(label);
        self.tabs.primary.remove(label);
    }

    /// Resolve scope from a trusted binding, including its canonical location.
    fn tab_folder(&mut self, label: &str) -> Result<PathBuf> {
        if self.reviews.contains_key(label) {
            return Err("repository_busy");
        }
        let folder = self.tabs.folder.clone().ok_or("host_unavailable")?;
        Ok(checkpoint::scope(self.owner(label)?, &folder))
    }

    /// An in-place operation needs a single writer and no outstanding private checkpoints.
    pub(super) fn no_drafts(&mut self, label: &str) -> Result<()> {
        let path = self.windows.get(label).ok_or("no_repository")?;
        if self.windows.values().filter(|p| *p == path).count() != 1 {
            return Err("repository_busy");
        }
        if self.tabs.folder.is_some() && !checkpoint::files(&self.tab_folder(label)?)?.is_empty() {
            return Err("repository_busy");
        }
        Ok(())
    }

    /// Transfer the precise active view to a new native recipient.
    ///
    /// # Errors
    /// Refuse invalid state, reused window labels and unbound or preview windows.
    pub fn detach(&mut self, label: &str, recipient: &str, value: &Value) -> Result<Value> {
        let Edit::Detach { view } = edit(value)? else {
            return Err("invalid_request");
        };
        if self.windows.contains_key(recipient) {
            return Err("repository_busy");
        }
        let folder = self.tab_folder(label)?;
        self.tabs.deliver(label, recipient, &folder, view)?;
        self.attach(label, recipient);
        self.tabs.parents.insert(recipient.into(), label.into());
        Ok(Value::Null)
    }

    /// Roll back a failed native window build. The sender still owns its open editor.
    pub fn undo_detach(&mut self, label: &str, recipient: &str) {
        if self
            .tabs
            .parents
            .get(recipient)
            .is_some_and(|parent| parent == label)
        {
            for owner in self
                .tabs
                .held
                .values_mut()
                .filter(|owner| *owner == recipient)
            {
                *owner = label.into();
            }
            self.close(recipient);
        }
    }

    /// A change of repository, even under the same visible name, ends return authority.
    fn parent(&self, label: &str) -> Option<&String> {
        self.tabs
            .parents
            .get(label)
            .filter(|parent| self.windows.get(*parent) == self.windows.get(label))
    }

    /// Never replay a primary layout into a second live window or detached recipient.
    fn first_window(&self, label: &str) -> bool {
        let path = self.windows.get(label);
        !self.tabs.parents.contains_key(label)
            && !self
                .tabs
                .started
                .iter()
                .any(|other| self.windows.get(other) == path)
    }

    /// The shortcut is device-wide and contains no IDs or repository-derived data.
    fn shortcut(&mut self, label: &str, value: Option<String>) -> Result<Value> {
        if !self.owner(label)?.writable() {
            return Err("read_only");
        }
        let root = self.tabs.folder.as_deref().ok_or("host_unavailable")?;
        if let Some(value) = value {
            device::set_shortcut(root, &value)?;
            return Ok(Value::Null);
        }
        Ok(json!(device::get_shortcut(root)))
    }

    /// Read the head first. A full snapshot crosses the bridge only after a newer commit.
    fn poll_tabs(&mut self, label: &str, folder: &Path, revision: u64) -> Result<Value> {
        let db = self.owner(label)?.connection(false)?;
        let head: i64 = db
            .query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
            .db()?;
        let current = if head as u64 > revision {
            self.read(label)?
        } else {
            Value::Null
        };
        let keys = self.draft_keys(label)?;
        let primary = self.first_window(label) && self.owner(label)?.writable();
        let recovered = self.tabs.recover(label, folder, keys.as_ref())?;
        let incoming = self.tabs.incoming.remove(label).unwrap_or_default();
        let mut response = json!({"current":current,"recovered":recovered.views,"incoming":incoming,"returning":self.parent(label).is_some()});
        if !recovered.damaged.is_empty() {
            response["draftDamaged"] = json!(true);
        }
        if primary {
            self.tabs.primary.insert(label.into());
            layout::resume(folder, keys.as_ref(), &mut response, &recovered.damaged);
        }
        if let Some(shortcut) = self.tabs.folder.as_deref().and_then(device::get_shortcut) {
            response["shortcut"] = json!(shortcut);
        }
        Ok(response)
    }

    /// Protected repositories also seal the separate, device-local draft store.
    fn draft_keys(&mut self, label: &str) -> Result<Option<crate::storage::Keys>> {
        let owner = self.owner(label)?;
        if owner.protected() {
            return Ok(Some(owner.keys()?.clone()));
        }
        Ok(None)
    }

    /// Apply only the calling window's own checkpoint, read or return operation.
    pub(super) fn tabs(&mut self, label: &str, value: &Value) -> Result<Value> {
        let folder = self.tab_folder(label)?;
        match edit(value)? {
            Edit::Reports { change } => return self.reports(label, &folder, change),
            Edit::Check { revision } => return self.poll_tabs(label, &folder, revision),
            Edit::Shortcut { value } => return self.shortcut(label, value),
            action @ (Edit::Presets {}
            | Edit::SavePreset { .. }
            | Edit::LoadPreset { .. }
            | Edit::DeletePreset { .. }) => {
                return self.presets(label, &folder, action);
            }
            Edit::Layout { layout } => {
                if !self.tabs.primary.contains(label) {
                    return Err("repository_busy");
                }
                layout::save(&folder, &layout, self.draft_keys(label)?.as_ref())?;
            }
            Edit::Save { view } => {
                let path = checkpoint::validate(&folder, &view)?;
                self.tabs.authorized(label, &path)?;
                checkpoint::persist(&path, &view, self.draft_keys(label)?.as_ref())?;
                self.tabs.held.insert(path, label.into());
            }
            Edit::Clear { id } => {
                let path = checkpoint::slot(&folder, &id)?;
                self.tabs.authorized(label, &path)?;
                if self.tabs.held.contains_key(&path) {
                    std::fs::remove_file(&path).map_err(|_| "storage_error")?;
                    self.tabs.held.remove(&path);
                }
            }
            Edit::Return { view } => {
                let parent = self.parent(label).ok_or("tab_parent_closed")?.clone();
                self.tabs.deliver(label, &parent, &folder, view)?;
            }
            Edit::Leave {} => self.close(label),
            Edit::Detach { .. } => return Err("invalid_request"),
        }
        Ok(Value::Null)
    }
}
