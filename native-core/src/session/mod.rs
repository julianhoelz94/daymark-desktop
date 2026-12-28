//! Window-bound routing. The desktop serializes calls on a worker outside the WebView event loop.

mod attachments;
mod callback;
mod connect;
mod health;
mod hosted;
mod installation;
mod migrate;
mod portable;
mod protection;
pub mod reconcile;
mod remote;
mod restore;
pub mod schedule;
mod tabs;
mod trial;
mod vault;

use crate::{Result, meetings, recovery, storage::Owner};
use restore::Review;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Native dialog response, produced outside the renderer.
pub enum Choice<'a> {
    /// No selection or cancelled dialog.
    None,
    /// File selected through a trusted host dialog.
    File(&'a Path),
    /// Destructive step confirmed in a native prompt.
    Confirmed,
}

/// Validate the complete envelope before opening any native dialog.
///
/// # Errors
/// Rejects unknown operations, extra properties and unstructured commands.
pub fn operation(request: &Value) -> Result<&str> {
    let bad = "invalid_request";
    let object = request.as_object().ok_or(bad)?;
    let kind = request["kind"].as_str().ok_or(bad)?;
    let names: Vec<&str> =
        serde_json::from_str(include_str!("../../operations.json")).map_err(|_| bad)?;
    let payload = match kind {
        "resource" | "openBookmark" | "saveResource" | "execute" | "schedule" | "trialPreview"
        | "trialConfirm" | "portable" | "health" | "migrate" | "reconcile" | "remote"
        | "hosted" | "protection" | "connect" => Some("command"),
        "tabs" => Some("edit"),
        _ => None,
    };
    if !names.contains(&kind)
        || object.len() != 1 + usize::from(payload.is_some())
        || payload.is_some_and(|field| !request[field].is_object())
    {
        return Err(bad);
    }
    Ok(kind)
}

/// Bound windows have no authority over another window's file, review or command stream.
#[derive(Default)]
pub struct Sessions {
    /// Native folder selections for readable exports.
    exports: HashMap<String, portable::Plan>,
    /// Local inspection state is scoped to the reviewing window.
    health: health::Reviews,
    /// Approved source mappings never cross window boundaries.
    imports: HashMap<String, migrate::Review>,
    /// Native-only encryption setup.
    protection: protection::Pending,
    /// Background upload and connection state.
    remote: remote::Jobs,
    /// Account pairing and transfer state.
    hosted: hosted::Hosted,
    /// Version-checked WebDAV work outside the registry lock.
    sync: connect::Queue,
    /// Installation key loaded lazily at the first editable open.
    device: Option<String>,
    /// Window transfers and local draft checkpoints.
    tabs: tabs::Tabs,
    /// Isolated opt-in test copies belong to this session.
    trials: trial::Trials,
    /// Host-configured local backup preferences, outside every repository.
    schedule_root: Option<PathBuf>,
    /// Canonical path to the only local SQLite owner for that file.
    owners: HashMap<PathBuf, Owner>,
    /// Window identity comes from the platform, never from a command.
    windows: HashMap<String, PathBuf>,
    /// Separate offline preview state for each window.
    reviews: HashMap<String, Review>,
    /// Physical duplicates of an open identity cannot upgrade or write.
    duplicates: HashSet<PathBuf>,
}

/// Derive a display name only. The path never comes back as a command argument.
fn name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// Read a complete workspace or perform one checked edit.
fn execute(owner: &mut Owner, command: Value, duplicate: bool) -> Result<Value> {
    let write = !matches!(command["kind"].as_str(), Some("read" | "timelineReview"));
    let mut snapshot = meetings::execute(owner.connection(write)?, command)?;
    if write {
        owner.persist()?;
    }
    snapshot["protected"] = json!(owner.protected());
    snapshot["hasKeys"] = json!(owner.keys().is_ok());
    if owner.writable() && snapshot["workflows"]["timeline"].is_object() {
        let id: String = owner
            .connection(false)?
            .query_row("SELECT id FROM temp.device_identity", [], |row| row.get(0))
            .map_err(|_| "storage_error")?;
        snapshot["workflows"]["timeline"]["device"] = json!(id);
    }
    snapshot["tabsEnabled"] = json!(true);
    let trial = trial::describe(owner)?;
    if !trial.is_null() {
        snapshot["trial"] = trial;
    }
    snapshot["writable"] = json!(owner.writable());
    snapshot["fileName"] = json!(name(owner.path()));
    snapshot["schemaVersion"] = json!(owner.schema_version());
    snapshot["canUpgrade"] = json!(!duplicate && owner.can_upgrade());
    Ok(snapshot)
}

impl Sessions {
    /// Select a protected backup destination and warn before writing readable resources.
    pub fn protected(&self, label: &str) -> bool {
        self.windows
            .get(label)
            .and_then(|path| self.owners.get(path))
            .is_some_and(Owner::protected)
    }

    /// Release a window and close its connection after the last reference.
    pub fn close(&mut self, label: &str) {
        self.close_tabs(label);
        self.health.close(label);
        self.exports.remove(label);
        self.imports.remove(label);
        self.protection.clear(label);
        self.hosted.close(label);
        self.remote.cancel(label);
        self.sync.cancel(label);
        self.trials.cancel(label);
        self.reviews.remove(label);
        if let Some(path) = self.windows.remove(label)
            && !self.windows.values().any(|other| other == &path)
        {
            self.owners.remove(&path);
            self.duplicates.remove(&path);
        }
    }

    /// Share a binding with a new host-created window. The picker can also be duplicated.
    pub fn attach(&mut self, label: &str, new_window: &str) {
        if let Some(path) = self.windows.get(label) {
            self.windows.insert(new_window.to_owned(), path.clone());
        }
    }

    /// Obtain the single owner for this platform window.
    fn owner(&mut self, label: &str) -> Result<&mut Owner> {
        self.windows
            .get(label)
            .and_then(|path| self.owners.get_mut(path))
            .ok_or("no_repository")
    }

    /// Read or write using only the calling window's current binding.
    fn command(&mut self, label: &str, command: Value) -> Result<Value> {
        let duplicate = self
            .windows
            .get(label)
            .is_some_and(|p| self.duplicates.contains(p));
        execute(self.owner(label)?, command, duplicate)
    }

    /// Refresh the saved view, including the first load of a second window.
    fn read(&mut self, label: &str) -> Result<Value> {
        self.command(label, json!({"kind":"read","version":1}))
    }

    /// Resolve common aliases before trying a new lease. Unrecognized aliases hit the OS lock.
    fn bind(&mut self, label: &str, path: &Path, create: bool) -> Result<Value> {
        if !create
            && let Ok(canonical) = path.canonicalize()
            && let Some(owner) = self.owners.get_mut(&canonical)
        {
            if owner.protected() {
                return Err("protection_required");
            }
            let state = execute(
                owner,
                json!({"kind":"read","version":1}),
                self.duplicates.contains(&canonical),
            )?;
            self.close(label);
            self.windows.insert(label.into(), canonical);
            return Ok(state);
        }
        let owner = if create {
            Owner::create(path)?
        } else {
            Owner::open(path)?
        };
        self.adopt(label, owner)
    }

    /// Keep a new lease only after validating identity, compatibility and the first read.
    fn adopt(&mut self, label: &str, mut owner: Owner) -> Result<Value> {
        let duplicate = self.owners.values().any(|other| {
            let (repo, history) = other.identity();
            repo == owner.identity().0 || history == owner.identity().1
        });
        if duplicate {
            owner.restrict()?;
        }
        self.identify(&mut owner)?;
        let state = execute(&mut owner, json!({"kind":"read","version":1}), duplicate)?;
        self.close(label);
        let path = owner.path().to_owned();
        if duplicate {
            self.duplicates.insert(path.clone());
        }
        self.windows.insert(label.into(), path.clone());
        self.owners.insert(path, owner);
        self.catch_up(label);
        Ok(state)
    }

    /// Handle a trusted file selection. No command field can select a target.
    fn selected(&mut self, label: &str, kind: &str, path: &Path) -> Result<Value> {
        match kind {
            "create" | "open" if !self.windows.contains_key(label) => {
                self.bind(label, path, kind == "create")
            }
            "backup" => {
                let owner = self.owner(label)?;
                if owner.protected() {
                    return owner.encrypted_copy(path);
                }
                let info = recovery::snapshot(owner.connection(false)?, path)?;
                Ok(
                    json!({"location":info["location"],"revision":info["revision"],"time":info["snapshotTime"]}),
                )
            }
            "addDestination" => self.add_destination(label, path),
            "preview" => self.review(label, path),
            "copy" => self.copy_review(label, path),
            _ => Err("invalid_request"),
        }
    }

    /// Dispatch an operation after the host has finished its modal interaction.
    ///
    /// # Errors
    /// Refuses unbound commands, malformed envelopes and unsafe file operations.
    pub fn dispatch(
        &mut self,
        label: &str,
        mut request: Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let kind = operation(&request)?;
        self.guard_protection(label, kind)?;
        // A preview owns no editor authority, even when the underlying owner is writable.
        if self.reviews.contains_key(label)
            && !matches!(
                kind,
                "preview" | "cancelPreview" | "copy" | "replace" | "close" | "current"
            )
        {
            return Err("read_only");
        }
        match (kind, choice) {
            ("portable", choice) => self.portable(label, &request["command"], choice),
            ("health", choice) => self.health(label, &request["command"], choice),
            ("migrate", choice) => self.migrate(label, &request["command"], choice),
            ("reconcile", choice) => self.reconcile(label, &request["command"], choice),
            ("remote", choice) => self.remote(label, &request["command"], choice),
            ("hosted", choice) => self.hosted(label, &request["command"], choice),
            ("protection", choice) => self.protection(label, &request["command"], choice),
            ("connect", choice) => self.connect(label, &request["command"], choice),
            ("current", _) if self.windows.contains_key(label) => self.read(label),
            ("tabs", _) => self.tabs(label, &request["edit"]),
            ("schedule", _) => self.schedule(label, request["command"].take()),
            ("trialPreview" | "trialConfirm" | "trialCancel" | "trialReturn", _) => {
                self.trial(label, &request)
            }
            ("resource" | "openBookmark" | "saveResource", choice) => {
                self.attachment(label, kind, &request["command"], choice)
            }
            ("execute", _) => self.command(label, request["command"].take()),
            ("close", _) => {
                self.close(label);
                Ok(Value::Null)
            }
            ("cancelPreview", _) => {
                self.reviews.remove(label);
                Ok(Value::Null)
            }
            ("replace" | "upgrade", Choice::Confirmed) => self.install(label, kind),
            (_, Choice::File(path)) => self.selected(label, kind, path),
            (_, Choice::None) => Ok(Value::Null),
            _ => Err("invalid_request"),
        }
    }
}
