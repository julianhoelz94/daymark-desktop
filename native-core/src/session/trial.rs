//! Window-bound, one-use reviews for separately identified local trial copies.

pub(super) mod append;
pub(super) mod generate;
mod registry;

use super::Sessions;
use crate::{DbResult, Result, recovery, storage::Owner};
use generate::{Graph, VERSION, generate};
use registry::Entry;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// The app supplies only a day or all three deterministic replay inputs.
#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Inputs {
    /// A fresh preview obtains entropy from the host, never from repository data.
    Fresh {
        /// Calendar day on the viewing device.
        anchor: String,
    },
    /// A deliberate replay uses only the recorded generator inputs.
    Replay {
        /// Calendar day of the previous trial.
        anchor: String,
        /// Previously displayed 32-digit lowercase hexadecimal value.
        seed: String,
        /// Version pinned on the first preview.
        version: u8,
    },
}

/// A private staged decision, replaced or consumed at the next trial operation.
struct Preview {
    /// Unique single-use token, unrelated to generated record identities.
    batch: String,
    /// Every committed source row is included in this fingerprint.
    expected: String,
    /// Private host location fixed when the preview is built.
    folder: PathBuf,
    /// Complete pending rows. No regeneration takes place on confirmation.
    graph: Graph,
}

impl Preview {
    /// Keep synthetic input handling independent of source inspection.
    fn new(command: &Value, folder: &Path, owner: &mut Owner) -> Result<Self> {
        let graph = match serde_json::from_value(command.clone()).map_err(|_| "invalid_request")? {
            Inputs::Fresh { anchor } => {
                generate(Uuid::new_v4().simple().to_string(), anchor, VERSION)?
            }
            Inputs::Replay {
                anchor,
                seed,
                version,
            } => generate(seed, anchor, version)?,
        };
        let expected = recovery::trial_token(owner.connection(true)?)?;
        Ok(Self {
            batch: Uuid::new_v4().to_string(),
            expected,
            folder: folder.into(),
            graph,
        })
    }

    /// Derive names from the private profile and a host-generated identifier only.
    fn path(&self, extension: &str) -> PathBuf {
        self.folder.join(format!("{}.{extension}", self.batch))
    }

    /// Display the exact destinations and counts of new application records.
    fn report(&self, owner: &Owner) -> Value {
        json!({
            "token": self.batch, "seed":self.graph.seed, "anchor":self.graph.anchor,
            "version":VERSION, "source":owner.path().to_string_lossy(),
            "target":self.path("daymark").to_string_lossy(),
            "backup":self.path("daymark-backup").to_string_lossy(),
            "counts":{"topic":2,"meeting":1,"point":2,"reply":1,"task":2,"occurrence":2,
                "planned_day":1,"meeting_task":2,"resource":1,"task_resource":1}
        })
    }

    /// Recheck content and confirmation before opening a backup destination.
    fn publish(&self, command: &Value, owner: &mut Owner) -> Result<Owner> {
        if command != &json!({"token":self.batch,"acknowledged":true}) {
            return Err("preview_required");
        }
        let db = owner.connection(true)?;
        if recovery::trial_token(db)? != self.expected {
            return Err("target_changed");
        }
        std::fs::create_dir_all(&self.folder).map_err(|_| "recovery_io")?;
        let backup = self.path("daymark-backup");
        let target = self.path("daymark");
        let receipt = recovery::snapshot(db, &backup)?;
        let identity = recovery::trial_copy(
            &backup,
            receipt["token"].as_str().ok_or("backup_failed")?,
            &self.expected,
            &target,
            |tx| append::append(tx, &self.graph, &self.batch),
            |repo, history| Entry::write(&self.path("json"), owner, (repo, history)),
        )?;
        let file = Owner::open(&target)?;
        if file.identity() != (identity.0.as_str(), identity.1.as_str()) {
            return Err("identity_changed");
        }
        Ok(file)
    }
}

/// Session state contains no inherited scheduling or delivery configuration.
#[derive(Default)]
pub(super) struct Trials {
    /// Host-defined device profile. Absence disables publication.
    folder: Option<PathBuf>,
    /// Pending decision by trusted window label.
    pending: HashMap<String, Preview>,
}

impl Trials {
    /// Release pending authority on cancellation, close or repository switch.
    pub(super) fn cancel(&mut self, label: &str) {
        self.pending.remove(label);
    }
}

/// Describe saved trial provenance on every read, including a fresh process.
pub(super) fn describe(owner: &mut Owner) -> Result<Value> {
    if owner.schema_version() < 3 {
        return Ok(Value::Null);
    }
    let marker = owner
        .connection(false)?
        .query_row(
            "SELECT batch_id,seed,anchor,generator,initial_revision FROM trial_batch",
            [],
            |row| {
                Ok(json!({
                    "batchId":row.get::<_,String>(0)?, "seed":row.get::<_,String>(1)?,
                    "anchor":row.get::<_,String>(2)?, "version":row.get::<_,u8>(3)?,
                    "initialRevision":row.get::<_,i64>(4)?
                }))
            },
        )
        .optional()
        .db()?;
    Ok(marker.unwrap_or(Value::Null))
}

impl Sessions {
    /// Configure a device-private folder at startup. No disk access until confirmation.
    pub fn set_trial_folder(&mut self, path: PathBuf) {
        self.trials = Trials {
            folder: Some(path),
            ..Trials::default()
        };
    }

    /// Avoid unseen drafts in a second window and refuse nested trials.
    fn trial_source(&mut self, label: &str) -> Result<&mut Owner> {
        let path = self.windows.get(label).ok_or("no_repository")?;
        if self.windows.values().filter(|other| *other == path).count() > 1 {
            return Err("repository_busy");
        }
        let owner = self.owner(label)?;
        if !describe(owner)?.is_null() {
            return Err("invalid_request");
        }
        Ok(owner)
    }

    /// Verify the original's identity before closing the trial. Keep every trial edit.
    fn return_to_original(&mut self, label: &str, folder: &Path) -> Result<Value> {
        let owner = self.owner(label)?;
        let marker = describe(owner)?;
        let batch = marker["batchId"].as_str().ok_or("invalid_request")?;
        let entry = Entry::load(folder, batch, owner)?;
        if let Some(existing) = self.owners.get(&entry.source) {
            entry.check(existing)?;
            return self.bind(label, &entry.source, false);
        }
        let source = Owner::open(&entry.source)?;
        entry.check(&source)?;
        self.adopt(label, source)
    }

    /// Consume every review once, even when a safety check fails.
    pub(super) fn trial(&mut self, label: &str, request: &Value) -> Result<Value> {
        let pending = self.trials.pending.remove(label);
        let folder = self.trials.folder.clone().ok_or("host_unavailable")?;
        let command = &request["command"];
        match request["kind"].as_str() {
            Some("trialPreview") => {
                let owner = self.trial_source(label)?;
                let preview = Preview::new(command, &folder, owner)?;
                let info = preview.report(owner);
                self.trials.pending.insert(label.to_owned(), preview);
                Ok(info)
            }
            Some("trialConfirm") => {
                let preview = pending.ok_or("preview_required")?;
                let owner = preview.publish(command, self.trial_source(label)?)?;
                let mut state = self.adopt(label, owner)?;
                state["safetyBackup"] = json!(preview.path("daymark-backup").to_string_lossy());
                Ok(state)
            }
            Some("trialCancel") => Ok(Value::Null),
            Some("trialReturn") => self.return_to_original(label, &folder),
            _ => Err("invalid_request"),
        }
    }
}
