//! Run remote destinations independently of local backups and of one another.
use super::{
    Jobs,
    backup::{Capture, Store},
    state::{Provider, Target},
};
use crate::{
    Result,
    session::{Sessions, schedule::catalog::Source},
    storage::Owner,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

/// Device-local consent for a specific file and a known point in its history.
#[derive(Deserialize, Serialize)]
pub(super) struct Approval {
    /// Hash of the canonical path, logical history and both approved recipients.
    pub scope: String,
    /// Most recently reviewed or scheduled revision.
    revision: i64,
    /// An equal revision on a different branch is not the same change.
    change: String,
}

/// Bind unattended delivery without persisting the raw file path or either key.
fn scope(owner: &Owner) -> Result<String> {
    let (repo, history) = owner.identity();
    Ok(format!(
        "{:x}",
        Sha256::new()
            .chain_update(owner.keys()?.recipient_hash(repo))
            .chain_update(history)
            .chain_update(owner.path().as_os_str().as_encoded_bytes())
            .finalize()
    ))
}

impl Target {
    /// Record the current head when the user explicitly enables automatic delivery.
    pub(super) fn configure_schedule(
        &mut self,
        owner: &mut Owner,
        enabled: bool,
        time: u64,
    ) -> Result<()> {
        self.automatic = enabled;
        self.approval = if enabled {
            let scope = scope(owner)?;
            let source = Source::read(owner.connection(false)?, time)?;
            Some(Approval {
                scope,
                revision: source.revision,
                change: source.change,
            })
        } else {
            None
        };
        Ok(())
    }

    /// Reject a copied file, changed keys, a rollback, or a fork behind the last capture.
    pub(super) fn approved(&self, owner: &mut Owner) -> bool {
        let Some(approval) = &self.approval else {
            return false;
        };
        if !self.automatic || scope(owner).as_ref() != Ok(&approval.scope) {
            return false;
        }
        let Ok(db) = owner.connection(false) else {
            return false;
        };
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM revision WHERE revision=?1 AND coalesce(change_id,'')=?2)",
            rusqlite::params![approval.revision, approval.change],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }
}

impl Sessions {
    /// Catch up during a trusted scheduler tick, never during an ordinary local save.
    pub(in crate::session) fn tick_remote(&mut self, time: u64) {
        let Some(root) = &self.schedule_root else {
            return;
        };
        for owner in self
            .owners
            .values_mut()
            .filter(|o| o.writable() && o.schema_version() == crate::storage::LATEST as u32)
        {
            for provider in [Provider::Dav, Provider::Drive] {
                let dir = provider.path(root, owner.identity().0);
                if self.remote.busy(&dir) {
                    continue;
                }
                if let Ok(Some(target)) = Target::load(&dir)
                    && target.automatic
                    && target.next <= time
                    && target.failure.is_none()
                    && target.approved(owner)
                {
                    let _ = self.remote.capture(owner, provider, dir, target, "", time);
                }
            }
        }
    }
}

impl Jobs {
    /// Capture one committed revision. The worker never holds the session lock.
    pub(super) fn capture(
        &mut self,
        owner: &mut Owner,
        provider: Provider,
        dir: PathBuf,
        mut target: Target,
        label: &str,
        time: u64,
    ) -> Result<()> {
        let source = Source::read(owner.connection(false)?, time)?;
        let manual = !label.is_empty();
        if !manual
            && target.pending.is_none()
            && target
                .history
                .last()
                .is_some_and(|v| v.source.change == source.change)
        {
            target.next = target.policy.next(time)?;
            return target.save(&dir);
        }
        // Only a new capture from the approved copy may advance the branch checkpoint.
        if target.pending.is_none()
            && (!manual || target.approved(owner))
            && let Some(approval) = &mut target.approval
        {
            approval.revision = source.revision;
            approval.change.clone_from(&source.change);
        }
        let captured = match Capture::take(owner, &target, source, manual) {
            Ok(job) => job,
            Err(error) => {
                target.failure = Some(error.to_owned());
                target.save(&dir)?;
                return Err(error);
            }
        };
        self.start(dir, label, move |net, path| {
            let result = captured.deliver(
                |target| Store::open(provider, target, net),
                path,
                &mut target,
            );
            if let Err(error) = result {
                target.failure = Some(error.to_owned());
                target.save(path)?;
            }
            result
        })
    }
}
