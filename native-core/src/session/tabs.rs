//! Scope every view, checkpoint and change notification to the invoking window's file.
mod checkpoint;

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
    /// Recover abandoned drafts just once per window binding.
    started: HashSet<String>,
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
            None if !path.try_exists().map_err(|_| "storage_error")? => Ok(()),
            _ => Err("repository_busy"),
        }
    }

    /// Recover orphaned checkpoints without disturbing another open window or an in-flight transfer.
    fn recover(
        &mut self,
        label: &str,
        folder: &Path,
        keys: Option<&crate::storage::Keys>,
    ) -> Result<Vec<Value>> {
        if self.started.contains(label) {
            return Ok(Vec::new());
        }
        let mut recovered = Vec::new();
        let mut files = Vec::new();
        for path in checkpoint::files(folder)? {
            if !self.held.contains_key(&path) {
                recovered.push(checkpoint::read(folder, &path, keys)?);
                files.push(path);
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
        let recovered = self.tabs.recover(label, folder, keys.as_ref())?;
        let incoming = self.tabs.incoming.remove(label).unwrap_or_default();
        Ok(
            json!({"current":current,"recovered":recovered,"incoming":incoming,"returning":self.parent(label).is_some()}),
        )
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
            Edit::Check { revision } => return self.poll_tabs(label, &folder, revision),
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
