//! Window-private, offline review and approved import of generated source trees.
mod inventory;
mod links;
mod merge;
mod notes;
mod publish;
mod rows;
mod source;
mod tasks;

use super::{Choice, Sessions};
use crate::{DbResult, Result, recovery};
use inventory::{Inventory, Names};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Unsupported input or impossible mapping.
const INVALID: &str = "migration_invalid";
/// Canceled, stale or incomplete approval.
const REVIEW: &str = "migration_review";

/// Strict renderer inputs. Paths are supplied separately by host dialogs.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    /// Capture one selected folder.
    Inspect {
        /// Revision visible at the start of review.
        expected_revision: i64,
        /// Compare the current imported pilot with a fresh source copy.
        compare: bool,
    },
    /// Review a specific source choice and topic mapping.
    Review {
        /// Capability of this window only.
        token: String,
        /// Markdown or SQLite.
        store: String,
        /// Explicit corrections to displayed labels.
        names: Names,
    },
    /// Publish an initial pilot.
    Import(Approval),
    /// Publish reconciled records in a third file.
    Reconcile(Approval),
    /// Release pending source authority.
    Cancel {
        /// Capability to discard.
        token: String,
    },
    /// Read the receipt without opening a new source.
    Report {},
}

/// Explicit consent for the exact proposal, including any omissions.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Approval {
    /// One-use reviewed capability.
    token: String,
    /// New readable file and, at cutover, both private backups.
    consent: bool,
    /// User reviewed individual omissions.
    omissions: bool,
    /// One side per disputed field or deletion.
    decisions: Names,
}

/// No paths or native capability tokens survive in an import receipt.
pub(super) struct Review {
    /// Native selected folder.
    root: PathBuf,
    /// Digest spanning every relative path and byte.
    digest: String,
    /// Includes application rows, active revision, IDs and retry receipts.
    pilot: String,
    /// Single-use review capability.
    token: String,
    /// Approved provisional graph.
    inventory: Inventory,
    /// Three-way comparison available only for a saved pilot.
    compare: Option<merge::Comparison>,
}

/// Fail closed when either input changes, including files not recognized by the parser.
fn unchanged(db: &mut Connection, pilot: &str, root: &Path, digest: &str) -> Result<source::Tree> {
    if recovery::trial_token(db)? != pilot {
        return Err("stale_revision");
    }
    let files = source::read(root)?;
    if source::fingerprint(&files) != digest {
        return Err("source_changed");
    }
    Ok(files)
}

/// Only an initial import represents the source before pilot edits. A reconciled
/// file stores the combined result, so reusing it could undo a pilot-only change.
fn pilot(db: &Connection) -> Result<Value> {
    let receipt = publish::receipt(db)?;
    if receipt["report"]["compare"] != false {
        return Err("migration_baseline");
    }
    Ok(receipt)
}

/// Build a comparison directly from saved records, without a renderer-supplied baseline.
fn comparison(db: &Connection, inv: &mut Inventory) -> Result<merge::Comparison> {
    let baseline = pilot(db)?;
    let records =
        serde_json::from_value(baseline["baseline"].clone()).map_err(|_| "migration_baseline")?;
    let graph = rows::read(db)?;
    if graph
        .rows
        .iter()
        .any(|(key, row)| key.starts_with("focus_session/") && row["stopped"].is_null())
    {
        return Err(REVIEW);
    }
    let compare = merge::Comparison::new(&records, graph, &inv.graph);
    if !inv.warnings.iter().any(|w| w["reason"] == "duplicateTopic")
        && let Some(title) = compare.duplicate_title(&inv.graph)?
    {
        inv.warn("duplicateTopic", &title);
    }
    Ok(compare)
}

impl Review {
    /// Capture the first proposal and reuse approved module labels during cutover.
    fn start(
        db: &mut Connection,
        root: &Path,
        revision: i64,
        compare: bool,
        device: &str,
    ) -> Result<Self> {
        let current: i64 = db
            .query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
            .db()?;
        if revision != current {
            return Err("stale_revision");
        }
        let names = if compare {
            serde_json::from_value(pilot(db)?["report"]["names"].clone())
                .map_err(|_| "migration_baseline")?
        } else {
            Names::new()
        };
        let root = root.canonicalize().map_err(|_| source::UNSAFE)?;
        let files = source::read(&root)?;
        let mut inventory = inventory::scan(&root, &files, "", &names, device)?;
        Ok(Self {
            compare: compare
                .then(|| comparison(db, &mut inventory))
                .transpose()?,
            root,
            digest: source::fingerprint(&files),
            pilot: recovery::trial_token(db)?,
            token: Uuid::new_v4().to_string(),
            inventory,
        })
    }

    /// Safely replace the old review and revoke its approval capability.
    fn update(
        mut self,
        db: &mut Connection,
        store: &str,
        names: &Names,
        device: &str,
    ) -> Result<Self> {
        if names.keys().any(|k| !self.inventory.names.contains_key(k)) {
            return Err(INVALID);
        }
        let tree = self.check(db)?;
        let mut labels = std::mem::take(&mut self.inventory.names);
        labels.extend(names.clone());
        self.inventory = inventory::scan(&self.root, &tree, store, &labels, device)?;
        if self.compare.is_some() {
            self.compare = Some(comparison(db, &mut self.inventory)?);
        }
        self.token = Uuid::new_v4().to_string();
        Ok(self)
    }

    /// Verify the selected folder and original repository against their captured fingerprints.
    fn check(&self, db: &mut Connection) -> Result<source::Tree> {
        unchanged(db, &self.pilot, &self.root, &self.digest)
    }

    /// Descriptive metadata only. Excludes host paths and raw bytes.
    fn summary(&self) -> Value {
        let mut summary = self.inventory.summary();
        summary["token"] = json!(self.token);
        summary["fingerprint"] = json!(self.digest);
        summary["compare"] = json!(self.compare.is_some());
        if let Some(compare) = &self.compare {
            summary["changes"] = json!(compare.changes);
        }
        summary
    }

    /// Accept only a reviewed, unambiguous import with explicit acknowledgement.
    fn approve(&self, approval: &Approval, compare: bool) -> Result<()> {
        if self.compare.is_some() != compare
            || !approval.consent
            || self.inventory.store.is_empty()
            || self.inventory.graph.rows.is_empty()
        {
            return Err(REVIEW);
        }
        if !self.inventory.warnings.is_empty()
            && (!approval.omissions
                || self
                    .inventory
                    .warnings
                    .iter()
                    .any(|item| item["reason"] == "duplicateTopic"))
        {
            return Err(REVIEW);
        }
        Ok(())
    }
}

impl Sessions {
    /// Take a capability from its original window only.
    fn pending_import(&mut self, label: &str, token: &str) -> Result<Review> {
        self.imports
            .remove(label)
            .filter(|r| r.token == token)
            .ok_or(REVIEW)
    }

    /// Disallow concurrent editors, unrelated previews and readable staging of protected owners.
    fn import_db(&mut self, label: &str) -> Result<&mut Connection> {
        if self.protected(label) {
            return Err("protected_operation");
        }
        if self.reviews.contains_key(label)
            || self
                .windows
                .values()
                .filter(|p| Some(*p) == self.windows.get(label))
                .count()
                != 1
        {
            return Err(REVIEW);
        }
        let owner = self.owner(label)?;
        if owner.schema_version() != crate::storage::LATEST as u32
            || !super::trial::describe(owner)?.is_null()
        {
            return Err(REVIEW);
        }
        owner.connection(true)
    }

    /// Route generated import and reconciliation operations in one window.
    ///
    /// # Errors
    /// Rejects stale or unsafe selections, invalid approvals and failed verification.
    pub(super) fn migrate(
        &mut self,
        label: &str,
        command: &Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let request =
            serde_json::from_value::<Request>(command.clone()).map_err(|_| "invalid_request")?;
        let device = self.device.clone().ok_or("no_repository")?;
        let proposal = match request {
            Request::Inspect {
                expected_revision,
                compare,
            } => {
                self.imports.remove(label);
                let Choice::File(root) = choice else {
                    return Ok(Value::Null);
                };
                Review::start(
                    self.import_db(label)?,
                    root,
                    expected_revision,
                    compare,
                    &device,
                )?
            }
            Request::Review {
                token,
                store,
                names,
            } => self.pending_import(label, &token)?.update(
                self.import_db(label)?,
                &store,
                &names,
                &device,
            )?,
            Request::Cancel { token } => {
                self.pending_import(label, &token)?;
                return Ok(Value::Null);
            }
            Request::Report {} => {
                return Ok(publish::receipt(self.import_db(label)?)?["report"].take());
            }
            Request::Import(approval) | Request::Reconcile(approval) => {
                let Choice::File(target) = choice else {
                    return Ok(Value::Null);
                };
                let review = self.pending_import(label, &approval.token)?;
                review.approve(&approval, command["kind"] == "reconcile")?;
                return publish::save(review, self.import_db(label)?, target, approval.decisions);
            }
        };
        let result = proposal.summary();
        self.imports.insert(label.into(), proposal);
        Ok(result)
    }
}
