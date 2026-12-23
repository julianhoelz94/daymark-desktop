//! Keep the reviewed bytes and active target pinned across native confirmation.

use super::{Sessions, name};
use crate::{Result, recovery, storage::Owner};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// A review binds two independently verified digests, never supplied by the renderer.
pub(super) struct Review {
    /// Candidate selected by the user.
    source: PathBuf,
    /// Digest of the verified file.
    token: String,
    /// Present only when replacement of a particular version is possible.
    current: Option<String>,
}

/// Extract a mandatory verifier without accepting an absent digest.
fn token(info: &Value) -> Result<String> {
    info["token"]
        .as_str()
        .map(String::from)
        .ok_or("invalid_backup")
}

/// Never reconnect a window after losing its physical lease to a different file.
fn reopen(path: &Path, expected: (&str, &str), result: &Result<Value>) -> Result<Owner> {
    if matches!(result, Err("identity_changed")) {
        return Err("identity_changed");
    }
    let owner = Owner::open(path)?;
    if owner.path() != path || owner.identity() != expected {
        return Err("identity_changed");
    }
    Ok(owner)
}

impl Sessions {
    /// Check whether this window is comparing a restorable version of its active file.
    fn comparison(
        &mut self,
        label: &str,
        path: &Path,
        info: &Value,
        digest: &str,
    ) -> Result<Option<Value>> {
        if !self.windows.contains_key(label) {
            return Ok(None);
        }
        let owner = self.owner(label)?;
        let (repository, history) = owner.identity();
        if !owner.writable() || info["repositoryId"] != repository || info["historyId"] != history {
            return Ok(None);
        }
        match recovery::compare(owner.connection(false)?, path, digest) {
            Ok(report) => Ok(Some(report)),
            Err("incompatible_writer") => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Preview only verified records and report differences when a protected replacement is possible.
    pub(super) fn review(&mut self, label: &str, path: &Path) -> Result<Value> {
        let info = recovery::preview(path)?;
        let digest = token(&info)?;
        let mut snapshot = recovery::preview_records(path, &digest)?;
        snapshot["fileName"] = json!(name(path));
        snapshot["writable"] = json!(false);
        snapshot["schemaVersion"] = info["schemaVersion"].clone();
        let mut result = json!({"snapshot": snapshot, "time":info["snapshotTime"],
            "counts":info["counts"], "location":info["location"]});
        let mut current = None;
        if let Some(report) = self.comparison(label, path, &info, &digest)? {
            result["differences"] = report["differences"].clone();
            result["target"] = report["current"]["location"].clone();
            result["targetRevision"] = report["current"]["revision"].clone();
            current = Some(token(&report["current"])?);
        }
        // A preview refuses all transfer polling. Retire this window's jobs now
        // so cancelling the preview cannot leave the repository permanently busy.
        self.sync.cancel(label);
        self.hosted.close(label);
        self.reviews.insert(
            label.into(),
            Review {
                source: path.into(),
                token: digest,
                current,
            },
        );
        Ok(result)
    }

    /// Publish under a new identity and switch only after checking the new file.
    pub(super) fn copy_review(&mut self, label: &str, path: &Path) -> Result<Value> {
        let review = self.reviews.get(label).ok_or("no_preview")?;
        let copy = recovery::independent_copy(&review.source, &review.token, path)?;
        let owner = Owner::open(path)?;
        if copy["repositoryId"] != owner.identity().0 || copy["historyId"] != owner.identity().1 {
            return Err("identity_changed");
        }
        self.adopt(label, owner)
    }

    /// Check exclusivity before taking the connection out of the registry.
    fn exclusive(&mut self, label: &str, upgrade: bool) -> Result<PathBuf> {
        let owner = self.owner(label)?;
        let path = owner.path().to_owned();
        if upgrade && !owner.can_upgrade() {
            return Err("upgrade_unavailable");
        }
        if self.windows.values().filter(|v| **v == path).count() != 1
            || self.duplicates.contains(&path)
        {
            return Err("repository_busy");
        }
        Ok(path)
    }

    /// The encrypted path never gives the selected file to a disk-backed SQLite connection.
    fn upgrade_encrypted(&mut self, label: &str, path: &Path) -> Result<Value> {
        let backup = path.with_file_name(format!("Daymark-safety-{}.daymark", Uuid::new_v4()));
        recovery::upgrade_protected(self.owner(label)?, &backup)?;
        let owner = self.owners.remove(path).ok_or("no_repository")?;
        self.close(label);
        let mut state = self.adopt(label, owner)?;
        state["safetyBackup"] = json!(backup.to_string_lossy());
        Ok(state)
    }

    /// Protect and exchange a complete file. Revalidate and rebind even after a refused swap.
    pub(super) fn install(&mut self, label: &str, kind: &str) -> Result<Value> {
        let upgrade = kind == "upgrade";
        let path = self.exclusive(label, upgrade)?;
        if upgrade && self.protected(label) {
            return self.upgrade_encrypted(label, &path);
        }
        let (repository, history) = self.owner(label)?.identity();
        let expected = (repository.to_owned(), history.to_owned());
        let backup =
            path.with_file_name(format!("Daymark-safety-{}.daymark-backup", Uuid::new_v4()));
        let result = if upgrade {
            let owner = self.owners.remove(&path).ok_or("no_repository")?;
            recovery::upgrade(owner, &backup)
        } else {
            let review = self.reviews.get(label).ok_or("no_preview")?;
            let current = review.current.as_deref().ok_or("different_repository")?;
            let owner = self.owners.remove(&path).ok_or("no_repository")?;
            recovery::replace(owner, &review.source, &review.token, current, &backup)
        };
        let mut owner = reopen(&path, (&expected.0, &expected.1), &result)
            .inspect_err(|_| self.close(label))?;
        if let Err(error) = result {
            // The original tabs are still live behind the read-only preview. Retain their leases.
            self.identify(&mut owner)?;
            self.owners.insert(path, owner);
            return Err(error);
        }
        self.close(label);
        let mut state = self.adopt(label, owner)?;
        state["safetyBackup"] = json!(backup.to_string_lossy());
        Ok(state)
    }
}
