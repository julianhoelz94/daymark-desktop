//! Consume one approved decision, under the same exclusive session guard as sync.

use super::{Choice, Proposal, REVIEW, Request, Sessions, file, fixture, inspect};
use crate::{Result, recovery};
use serde_json::{Value, json};
use uuid::Uuid;

impl Sessions {
    /// Require the exact closed image for a retained delivery or a new native selection.
    pub(super) fn backup_review(
        &mut self,
        label: &str,
        revision: i64,
        path: &std::path::Path,
    ) -> Result<Value> {
        if self.owner(label)?.protected() {
            return Err("protected_operation");
        }
        let info = recovery::preview(path)?;
        let token = info["token"].as_str().ok_or("invalid_backup")?;
        self.compare_point(
            label,
            revision,
            recovery::point::Source::Snapshot(path.to_owned(), token.into()),
        )
    }

    /// Explicit read-only diagnostics can operate without a writable repository.
    pub(super) fn diagnose(
        &mut self,
        label: &str,
        request: Request,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let (summary, mut history) = if let Request::Check { revision } = request {
            let db = self.owner(label)?.connection(false)?;
            inspect::version(db, revision)?;
            let report = inspect::report(db);
            let range = if report["verified"] == true
                && matches!(report["schema"].as_i64(), Some(4..=crate::storage::LATEST))
            {
                inspect::span(db)?
            } else {
                Value::Null
            };
            (report, range)
        } else {
            let Some(path) = file(choice)? else {
                return Ok(Value::Null);
            };
            (inspect::closed(path)?, Value::Null)
        };
        if history.is_object() {
            history["encrypted"] = json!(self.owner(label)?.protected());
            history["snapshots"] = self
                .retained(label, None)
                .map(|v| v.0)
                .unwrap_or_else(|_| json!([]));
        }
        let report = json!({"diagnostic":summary,"history":history});
        Ok(self
            .health
            .stage(label, Proposal::Diagnostics(summary), report))
    }

    /// Check that the selected approval and mode match. Recheck all mutable state after consent.
    pub(super) fn decide(
        &mut self,
        label: &str,
        previous: Option<(String, Proposal)>,
        request: Request,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let (expected, proposal) = previous.ok_or(REVIEW)?;
        match (request, proposal) {
            (Request::Export { token }, Proposal::Diagnostics(summary)) if token == expected => {
                let Some(path) = file(choice)? else {
                    return Ok(Value::Null);
                };
                inspect::export(path, &summary)
            }
            (
                Request::Apply {
                    token,
                    acknowledged: true,
                },
                Proposal::Fixture {
                    expected: state,
                    delivery,
                    batch,
                },
            ) if token == expected => {
                self.no_drafts(label)?;
                if self.exposure(label)? != delivery {
                    return Err("target_changed");
                }
                let folder = self.pins(label)?;
                let db = self.owner(label)?.connection(true)?;
                if recovery::trial_token(db)? != state {
                    return Err("target_changed");
                }
                batch.commit(db, &folder, &state)
            }
            (
                Request::Recover {
                    token,
                    acknowledged: true,
                },
                Proposal::Restore {
                    expected: state,
                    target,
                    source,
                },
            ) if token == expected => {
                let Some(path) = file(choice)? else {
                    return Ok(Value::Null);
                };
                self.no_drafts(label)?;
                let folder = self.pins(label)?;
                let owner = self.owner(label)?;
                if recovery::trial_token(owner.connection(false)?)? != state {
                    return Err("target_changed");
                }
                let safety = Uuid::new_v4().to_string();
                if owner.protected() {
                    std::fs::create_dir_all(&folder).map_err(|_| "backup_failed")?;
                    owner.encrypted_copy(&folder.join(format!("{safety}.daymark")))?;
                    return source
                        .sealed(owner, Some((&target, path)))
                        .map(|(report, _)| report);
                }
                let db = owner.connection(false)?;
                fixture::protect(db, &folder, &safety, &state)?;
                source.publish(db, &target, path)
            }
            _ => Err(REVIEW),
        }
    }
}
