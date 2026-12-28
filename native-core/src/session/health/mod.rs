//! Offline health review, verified recovery and opt-in test batches in the current repository.

mod decision;
mod fixture;
mod inspect;
mod prune;

use super::{Choice, Sessions};
use crate::{
    Result,
    recovery::{self, point::Source},
    storage::Owner,
};
use fixture::{Batch, Pin};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Reject unknown inputs with no diagnostic text from the file.
const BAD: &str = "invalid_request";
/// Missing or non-contiguous history never authorizes speculative recovery.
const GAP: &str = "history_gap";
/// Decisions are scoped to one window and consumed only once.
const REVIEW: &str = "preview_required";

/// Only host-generated state, including all paths and generated fixture bodies.
#[derive(Default)]
pub(super) struct Reviews(HashMap<String, (String, Proposal)>);

/// The type of decision prevents reusing an export ticket to commit changes.
enum Proposal {
    /// Exact redacted summary shown to the user.
    Diagnostics(Value),
    /// Original source and reviewed target hashes.
    Restore {
        /// Verified live content.
        expected: String,
        /// Verified proposed result.
        target: String,
        /// Private recovery origin.
        source: Source,
    },
    /// One frozen decision with local backup and sync status.
    Fixture {
        /// Verified repository fingerprint.
        expected: String,
        /// Committed queue and exposure state.
        delivery: (u64, bool, bool, String),
        /// Proposed inserts or selective removals.
        batch: Batch,
    },
}

impl Reviews {
    /// Destroy authority on window close, switch, cancellation or another proposal.
    pub(super) fn close(&mut self, label: &str) {
        self.0.remove(label);
    }

    /// Browsing a point keeps the displayed diagnostic exportable until a new review replaces it.
    fn take(&mut self, label: &str, request: &Request) -> Option<(String, Proposal)> {
        let browsing = matches!(
            request,
            Request::Point { .. } | Request::Snapshot { .. } | Request::Retained { .. }
        );
        if browsing && matches!(self.0.get(label), Some((_, Proposal::Diagnostics(_)))) {
            return None;
        }
        self.0.remove(label)
    }

    /// Issue a one-use capability with no path or digest accepted from the renderer.
    fn stage(&mut self, label: &str, proposal: Proposal, mut response: Value) -> Value {
        let token = Uuid::new_v4().to_string();
        response["token"] = json!(token);
        self.0.insert(label.into(), (token, proposal));
        response
    }
}

/// A closed contract for read-only measurements and explicit one-use decisions.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    /// Inspect a selected closed file, including damage that prevents a normal open.
    InspectFile {},
    /// Inspect the active committed head.
    Check {
        /// Version currently displayed.
        revision: i64,
    },
    /// Standalone session metrics with no arbitrary strings.
    Performance {
        /// Active revision.
        revision: i64,
        /// Allowlisted clocks and heap observation.
        metrics: inspect::Metrics,
    },
    /// Save a previewed, redacted diagnostic.
    Export {
        /// Host-owned preview ticket.
        token: String,
    },
    /// Compare a previously verified snapshot.
    Snapshot {
        /// Current displayed head.
        revision: i64,
    },
    /// Select a catalog version by opaque ID, never by a renderer-provided path.
    Retained {
        /// Current displayed head.
        revision: i64,
        /// Previously delivered local snapshot.
        id: String,
    },
    /// Rehearse reverse replay to an exact historical point.
    Point {
        /// Displayed head.
        revision: i64,
        /// Requested earlier committed state.
        target: i64,
    },
    /// Save only a rehearsed and verified point to a new location.
    Recover {
        /// Host-owned preview ticket.
        token: String,
        /// Separate confirmation after reviewing the comparison.
        acknowledged: bool,
    },
    /// Display a proposal before any insert.
    Generate {
        /// Displayed head.
        revision: i64,
        /// Local calendar day.
        anchor: String,
    },
    /// Fetch locally authored batches and their restart-safe recovery options.
    Batches {
        /// Displayed head.
        revision: i64,
    },
    /// Rehearse a selective batch deletion.
    Remove {
        /// Displayed head.
        revision: i64,
        /// Previously committed batch ID.
        batch: String,
    },
    /// Compare a complete pre-batch image without replacing the open file.
    Rollback {
        /// Displayed head.
        revision: i64,
        /// Previously committed batch ID.
        batch: String,
    },
    /// Consume explicit consent for the exact proposed batch action.
    Apply {
        /// Host-owned preview ticket.
        token: String,
        /// Separate consent to write in place.
        acknowledged: bool,
    },
    /// Forget a ticket immediately.
    Cancel {},
}

/// All plaintext staging is forbidden for an encrypted owner.
fn plain(owner: &mut Owner, revision: i64) -> Result<&mut rusqlite::Connection> {
    if owner.protected() {
        return Err("protected_operation");
    }
    if !super::trial::describe(owner)?.is_null() {
        return Err(BAD);
    }
    let db = owner.connection(true)?;
    inspect::version(db, revision)?;
    Ok(db)
}

impl Sessions {
    /// Backup names are scoped by the live repository identity, never an incoming path.
    fn pins(&mut self, label: &str) -> Result<PathBuf> {
        let root = self.schedule_root.clone().ok_or("schedule_unavailable")?;
        Ok(root.join("rollback").join(self.owner(label)?.identity().0))
    }

    /// Show any later work that would be missing in the disconnected recovery.
    fn compare_point(&mut self, label: &str, revision: i64, source: Source) -> Result<Value> {
        let owner = self.owner(label)?;
        let db = owner.connection(false)?;
        inspect::version(db, revision)?;
        if let Source::History(target) = &source {
            inspect::within(db, *target)?;
        }
        let expected = recovery::trial_token(db)?;
        let (mut report, target) = if owner.protected() {
            source.sealed(owner, None)?
        } else {
            source.compare(owner.connection(false)?)?
        };
        report["encrypted"] = json!(owner.protected());
        Ok(self.health.stage(
            label,
            Proposal::Restore {
                source,
                expected,
                target,
            },
            report,
        ))
    }

    /// Freeze current content, peer delivery and rollback scope before asking for consent.
    fn propose_batch(&mut self, label: &str, revision: i64, batch: Batch) -> Result<Value> {
        self.no_drafts(label)?;
        let delivery = self.exposure(label)?;
        let owner = self.owner(label)?;
        let db = plain(owner, revision)?;
        let expected = recovery::trial_token(db)?;
        let report = json!({"name":super::name(owner.path()),"repository":owner.identity().0,"revision":revision,
            "pending":delivery.0,"sync":delivery.1,"remote":delivery.2,"plan":batch.report});
        Ok(self.health.stage(
            label,
            Proposal::Fixture {
                expected,
                delivery,
                batch,
            },
            report,
        ))
    }

    /// The entire dispatch including the second precondition check runs under the host registry lock.
    pub(super) fn health(
        &mut self,
        label: &str,
        command: &Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let request = serde_json::from_value(command.clone()).map_err(|_| {
            self.health.close(label);
            BAD
        })?;
        let previous = self.health.take(label, &request);
        match request {
            Request::Cancel {} => Ok(Value::Null),
            Request::Performance { revision, metrics } => {
                let db = self.owner(label)?.connection(false)?;
                let (summary, view) = inspect::performance(db, revision, metrics)?;
                Ok(self
                    .health
                    .stage(label, Proposal::Diagnostics(summary), view))
            }
            Request::InspectFile {} | Request::Check { .. } => {
                self.diagnose(label, request, choice)
            }
            Request::Export { .. } | Request::Apply { .. } | Request::Recover { .. } => {
                self.decide(label, previous, request, choice)
            }
            Request::Snapshot { revision } => match file(choice)? {
                Some(path) => self.backup_review(label, revision, path),
                None => Ok(Value::Null),
            },
            Request::Retained { revision, id } => {
                let (_, path) = self.retained(label, Some(&id))?;
                self.backup_review(label, revision, &path.ok_or(BAD)?)
            }
            Request::Point { revision, target } => {
                self.compare_point(label, revision, Source::History(target))
            }
            Request::Generate { revision, anchor } => {
                self.propose_batch(label, revision, Batch::fresh(anchor)?)
            }
            Request::Batches { revision } => {
                let folder = self.pins(label)?;
                fixture::list(plain(self.owner(label)?, revision)?, &folder)
            }
            Request::Remove { revision, batch } => {
                let folder = self.pins(label)?;
                let proposal =
                    Batch::removal(plain(self.owner(label)?, revision)?, &folder, batch)?;
                self.propose_batch(label, revision, proposal)
            }
            Request::Rollback { revision, batch } => {
                let folder = self.pins(label)?;
                let pin = Pin::load(plain(self.owner(label)?, revision)?, &folder, &batch)?;
                self.compare_point(label, revision, pin.snapshot(&folder, &batch))
            }
        }
    }
}

/// A cancelled native selection carries no implicit target.
fn file(choice: Choice<'_>) -> Result<Option<&Path>> {
    match choice {
        Choice::File(path) => Ok(Some(path)),
        Choice::None => Ok(None),
        Choice::Confirmed => Err(BAD),
    }
}
