//! Only an explicitly connected, qualified WebDAV target can send encrypted journal snapshots.
mod exchange;
#[cfg(test)]
mod tests;

use super::{Choice, Sessions, reconcile, remote};
use crate::{Result, recovery, storage::Owner};
use exchange::Job;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use uuid::Uuid;

/// Provider name stored in the local connection journal.
const METHOD: &str = "webdav";

/// At most one transfer per physical owner, shared by every window on that file.
#[derive(Default)]
pub(super) struct Queue(HashMap<String, Job>, #[cfg(test)] Option<remote::Dav>);
impl Queue {
    /// Discard unfinished responses if their initiating window is closed.
    pub(super) fn cancel(&mut self, label: &str) {
        self.0.retain(|_, job| job.label != label);
    }
}

/// A verified version is required to switch authorities. Never write plaintext for a locked file.
pub(super) fn guard_switch(
    owner: &mut Owner,
    root: &Path,
    provider: &str,
    destination: &str,
) -> Result<()> {
    if !reconcile::switching(owner, root, provider, destination)? {
        return Ok(());
    }
    let folder = root.join("before-switch");
    std::fs::create_dir_all(&folder).map_err(|_| "backup_failed")?;
    let pin = folder.join(Uuid::new_v4().to_string());
    if owner.protected() {
        owner.encrypted_copy(&pin.with_extension("daymark"))?;
    } else {
        recovery::snapshot(
            owner.connection(false)?,
            &pin.with_extension("daymark-backup"),
        )?;
    }
    Ok(())
}

/// The webview never selects a URL for live writes. Only local qualified settings are used.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    /// Inspect local size and destination identity before consent.
    Review {},
    /// Recheck the exact approval displayed before enabling.
    Pair {
        /// Local repository and destination fingerprint.
        review: String,
    },
    /// Schedule one transfer.
    Sync {},
    /// Advance an existing transfer from the initiating window.
    Poll {
        /// Only the window awaiting this specific transfer can collect it.
        job: String,
    },
    /// Stop synchronizing and retain the outstanding changes.
    Disconnect {},
}

/// Bind a preview to the actual connection and complete journal bytes.
fn preview(owner: &mut Owner, destination: &str, binding: &str) -> Result<Value> {
    owner.connection(true)?;
    let recipients = owner.keys()?.recipient_hash(owner.identity().0);
    let packet = zeroize::Zeroizing::new(reconcile::outbound(owner)?);
    let (repo, history) = owner.identity();
    let review = format!(
        "{:x}",
        Sha256::new()
            .chain_update(destination)
            .chain_update(binding)
            .chain_update(recipients)
            .chain_update(owner.path().as_os_str().as_encoded_bytes())
            .chain_update(packet.as_slice())
            .finalize()
    );
    Ok(
        json!({"repository":repo,"history":history,"destination":destination,"size":packet.len(),"review":review}),
    )
}

impl Sessions {
    /// Include current delivery state in any privileged, in-place test batch confirmation.
    pub(super) fn exposure(&mut self, label: &str) -> Result<(u64, bool, bool, String)> {
        let root = self.schedule_root.clone().ok_or("host_unavailable")?;
        let owner = self.owner(label)?;
        let state = reconcile::status(owner, &root)?;
        let repo = owner.identity().0.to_owned();
        if self.sync.0.contains_key(&repo) {
            return Err("repository_busy");
        }
        let backup = remote::enabled(&root, &repo)?;
        let pending = state["upload"].as_u64().unwrap_or(0);
        let targets = remote::fingerprint(&root, &repo)?;
        let fingerprint = format!("{:x}", Sha256::digest(format!("{state}{targets}")));
        Ok((pending, state["provider"].is_string(), backup, fingerprint))
    }

    /// Reject mismatched windows, stale previews and changes to a connection during transfer.
    pub(super) fn connect(
        &mut self,
        label: &str,
        command: &Value,
        _choice: Choice<'_>,
    ) -> Result<Value> {
        let edit: Request =
            serde_json::from_value(command.clone()).map_err(|_| "invalid_request")?;
        let root = self.schedule_root.clone().ok_or("host_unavailable")?;
        let repo = self.owner(label)?.identity().0.to_owned();
        if matches!(edit, Request::Disconnect {}) {
            self.owner(label)?.connection(true)?;
            reconcile::disconnect(self.owner(label)?, &root, METHOD)?;
            self.sync.0.remove(&repo);
            return Ok(json!({"done":true}));
        }
        if let Request::Poll { job } = &edit {
            return self.advance_job(label, &repo, &root, job);
        }
        if self.sync.0.contains_key(&repo) {
            return Err("repository_busy");
        }
        if matches!(edit, Request::Sync {}) {
            let result = self.start_job(label, &repo, &root);
            if let Err(code) = &result {
                // Background sync must stop when credentials or the destination are unavailable.
                let _ = reconcile::failed(self.owner(label)?, &root, METHOD, code);
            }
            return result;
        }
        let (dav, binding) = remote::live(&root, &repo)?;
        let owner = self.owner(label)?;
        let destination = dav.destination();
        match edit {
            Request::Review {} => preview(owner, destination, &binding),
            Request::Pair { review } => {
                if preview(owner, destination, &binding)?["review"] != review {
                    return Err("target_changed");
                }
                guard_switch(owner, &root, METHOD, destination)?;
                reconcile::pair(owner, &root, METHOD, destination)?;
                Ok(json!({"done":true}))
            }
            _ => Err("invalid_request"),
        }
    }

    /// Start a transfer only after validating the exact paired destination and local keys.
    fn start_job(&mut self, label: &str, repo: &str, root: &Path) -> Result<Value> {
        let (dav, binding) = remote::live(root, repo)?;
        #[cfg(test)]
        let dav = self.sync.1.take().unwrap_or(dav);
        let owner = self.owner(label)?;
        reconcile::active(owner, root, METHOD, dav.destination())?;
        owner.keys()?;
        let job = Job::start(label, dav, binding)?;
        let progress = json!({"done":false,"job":job.id});
        self.sync.0.insert(repo.to_owned(), job);
        Ok(progress)
    }

    /// A delayed response may never acknowledge new work, a switched destination or a closed file.
    fn advance_job(&mut self, label: &str, repo: &str, root: &Path, id: &str) -> Result<Value> {
        let mut job = self.sync.0.remove(repo).ok_or("sync_inactive")?;
        if job.label != label || job.id != id {
            self.sync.0.insert(repo.to_owned(), job);
            return Err("repository_busy");
        }
        let owner = self.owner(label)?;
        match job.poll(owner, root) {
            Ok(false) => {
                self.sync.0.insert(repo.to_owned(), job);
                Ok(json!({"done":false,"job":id}))
            }
            Ok(true) => Ok(json!({"done":true})),
            Err(code) => {
                let _ = reconcile::failed(owner, root, METHOD, code);
                Err(code)
            }
        }
    }
}
