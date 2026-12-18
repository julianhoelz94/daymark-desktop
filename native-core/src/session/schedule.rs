//! Device-local, independent backup schedules. No account, provider, or portable queue.

mod archive;
pub(super) mod catalog;
pub(super) mod retention;

use super::Sessions;
use crate::{Result, storage::Owner};
use catalog::{Catalog, Policy, Source};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Only opaque destination and version IDs cross the bridge. Paths come from a native dialog.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    /// Read persisted status and history.
    Status {},
    /// Deliver an immediate, retention-exempt version or retry outstanding work.
    Manual {
        /// Destination in the open repository's local catalog.
        id: String,
    },
    /// Adjust the frequency and all retention tiers for one destination.
    Configure {
        /// Destination selected by the user.
        id: String,
        /// Checked interval and nonnegative retention counts.
        policy: Policy,
    },
    /// Keep a particular automatic version until explicitly unpinned.
    Pin {
        /// Destination selected by the user.
        id: String,
        /// Version selected within this destination.
        version: String,
        /// Whether automatic retirement is prohibited.
        pinned: bool,
    },
    /// Forget a destination without removing any delivered file.
    Remove {
        /// Destination selected by the user.
        id: String,
    },
}

/// Read the device clock in UTC. Civil time and UTC offsets never identify a job.
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Sessions {
    /// Set the private location supplied by the platform host before binding a workspace.
    pub fn set_backup_folder(&mut self, root: PathBuf) {
        self.schedule_root = Some(root);
    }

    /// Check once after a successful open. A missing drive cannot prevent local use.
    pub(super) fn catch_up(&mut self, label: &str) {
        if let Some(root) = self.schedule_root.clone()
            && let Ok(owner) = self.owner(label)
        {
            let _ = scheduled(owner, &root, now());
        }
    }

    /// Run once per physical owner, regardless of tab count. Failures remain in the catalog.
    pub fn tick_schedules(&mut self) {
        self.tick_schedules_at(now());
    }

    /// Accept a clock reading from the trusted scheduler, never from a renderer command.
    pub fn tick_schedules_at(&mut self, time: u64) {
        self.tick_remote(time);
        if let Some(root) = &self.schedule_root {
            for owner in self.owners.values_mut() {
                let _ = scheduled(owner, root, time);
            }
        }
    }

    /// Load only the caller's device-local settings and bound writable owner.
    fn local_backups(&mut self, label: &str) -> Result<(Catalog, &mut Owner)> {
        let root = self.schedule_root.clone().ok_or("schedule_unavailable")?;
        let owner = self.owner(label)?;
        let catalog = Catalog::open(owner, &root, now())?;
        Ok((catalog, owner))
    }

    /// Add a native folder only if it exists. A private marker recognizes this removable volume.
    pub(super) fn add_destination(&mut self, label: &str, path: &Path) -> Result<Value> {
        let (mut catalog, _) = self.local_backups(label)?;
        catalog.add(path, now())?;
        catalog.save()?;
        Ok(catalog.report())
    }

    /// Dispatch schedule actions independently of edits and of every other destination.
    pub(super) fn schedule(&mut self, label: &str, command: Value) -> Result<Value> {
        let request: Request = serde_json::from_value(command).map_err(|_| "invalid_request")?;
        let (mut catalog, owner) = self.local_backups(label)?;
        let time = now();
        match request {
            Request::Status {} => (),
            Request::Manual { id } => {
                catalog.target(&id)?;
                run(&mut catalog, owner, time, Some(&id))?;
            }
            Request::Configure { id, policy } => {
                let dest = catalog.target(&id)?;
                dest.next = policy.next(time)?;
                dest.policy = policy;
                dest.rotate = true;
                catalog.save()?;
                rotate(&mut catalog, &id)?;
            }
            Request::Pin {
                id,
                version,
                pinned,
            } => {
                let dest = catalog.target(&id)?;
                let item = dest
                    .history
                    .iter_mut()
                    .find(|v| v.id == version)
                    .ok_or("invalid_request")?;
                item.pinned = pinned;
                catalog.save()?;
            }
            Request::Remove { id } => catalog.remove(&id)?,
        }
        Ok(catalog.report())
    }
}

/// Opening or resuming coalesces all elapsed slots into one check for the latest changed head.
fn scheduled(owner: &mut Owner, root: &Path, time: u64) -> Result<()> {
    if owner.protected() {
        return Ok(());
    }
    let mut catalog = Catalog::open(owner, root, time)?;
    run(&mut catalog, owner, time, None)
}

/// Share one capture across destinations due for the same committed head.
fn run(catalog: &mut Catalog, owner: &mut Owner, time: u64, manual: Option<&str>) -> Result<()> {
    // Finish old immutable deliveries first. If another interval elapsed meanwhile,
    // a single capture below can protect newer work during this same open.
    let waiting: Vec<_> = catalog
        .targets
        .iter()
        .filter(|t| t.pending.is_some() && manual.is_none_or(|id| t.id == id))
        .map(|t| t.id.clone())
        .collect();
    for id in waiting {
        process(catalog, &id, time)?;
        if manual.is_some() {
            return Ok(());
        }
    }
    let db = owner.connection(false)?;
    let source = Source::read(db, time)?;
    let targets: Vec<_> = catalog
        .targets
        .iter()
        .filter(|t| t.pending.is_none() && manual.map_or(t.due(time), |id| t.id == id))
        .map(|t| t.id.clone())
        .collect();
    let mut captured = None;
    for id in &targets {
        let target = catalog.target(id)?;
        if manual.is_some() || target.next <= time && target.changed(&source) {
            let job = captured.get_or_insert_with(|| {
                archive::capture(db, &catalog.root, &source, manual.is_some())
            });
            catalog.enqueue(id, job.clone())?;
        }
    }
    for id in targets {
        process(catalog, &id, time)?;
    }
    Ok(())
}

/// Verify and commit delivery before any retirement. An error never advances a pending job.
fn process(catalog: &mut Catalog, id: &str, time: u64) -> Result<()> {
    let root = catalog.root.clone();
    let target = catalog.target(id)?;
    if let Some(job) = target.pending.clone() {
        if let Err(error) = archive::deliver(&root, target, &job) {
            return catalog.fail(id, error);
        }
        let target = catalog.target(id)?;
        target.pending = None;
        target.failure = None;
        target.history.push(job.clone());
        target.rotate = true;
        target.next = target.policy.next(job.source.time)?;
        catalog.save()?;
        catalog.release(&job);
    } else if target.next <= time && target.failure.is_none() {
        target.next = target.policy.next(time)?;
        catalog.save()?;
    }
    rotate(catalog, id)
}

/// Resume partially completed rotation safely on the next tick.
fn rotate(catalog: &mut Catalog, id: &str) -> Result<()> {
    let target = catalog.target(id)?;
    if !target.rotate || target.pending.is_some() {
        return Ok(());
    }
    if let Err(error) = retention::prune(target) {
        return catalog.fail(id, error);
    }
    target.rotate = false;
    target.failure = None;
    catalog.save()
}

impl Sessions {
    /// List recent closed deliveries without exposing their paths. Revalidate one exact version
    /// on selection, including its original destination marker, revision and complete digest.
    pub(super) fn retained(
        &mut self,
        label: &str,
        selected: Option<&str>,
    ) -> Result<(Value, Option<PathBuf>)> {
        if self.owner(label)?.protected() {
            return Err("protected_operation");
        }
        let (catalog, _) = self.local_backups(label)?;
        let mut versions = Vec::new();
        for destination in &catalog.targets {
            for item in destination.history.iter().rev().take(20) {
                if selected == Some(item.id.as_str()) {
                    archive::connected(destination)?;
                    archive::verify(destination, item)?;
                    return Ok((Value::Null, Some(archive::path(destination, item))));
                }
                versions.push(serde_json::json!({"id":item.id,"time":item.source.time,
                    "revision":item.source.revision}));
            }
        }
        Ok((Value::Array(versions), None))
    }
}
