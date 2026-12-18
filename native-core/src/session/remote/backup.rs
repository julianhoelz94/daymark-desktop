//! Verified encrypted capture, resumable immutable delivery and last-verified rotation.
use super::{
    Dav, digest,
    drive::Drive,
    http::Net,
    oauth::Client,
    state::{Provider, Target, checksum, filename, write},
};
use crate::{
    Result,
    session::schedule::{
        catalog::{Source, Version},
        retention,
    },
    storage::{Keys, Owner},
};
use std::{fs, path::Path};
use uuid::Uuid;
use zeroize::Zeroizing;

/// Authenticated connection to a single approved destination.
pub(super) enum Store {
    /// Conditional HTTPS collection.
    Dav(Dav),
    /// Drive file access on the verified account only.
    Drive(Drive),
}

impl Store {
    /// Never change providers in response to an authentication or upload failure.
    pub fn open(provider: Provider, target: &Target, net: Net) -> Result<Self> {
        match provider {
            Provider::Dav => Ok(Self::Dav(target.dav(net)?)),
            Provider::Drive => Ok(Self::Drive(target.drive(net, Client::configured()?)?)),
        }
    }

    /// Refresh discovery without granting deletion rights over unfamiliar objects.
    pub fn list(&self, target: &mut Target) -> Result<()> {
        let items = match self {
            Self::Dav(client) => client
                .list()?
                .into_iter()
                .map(|name| (name, String::new()))
                .collect(),
            Self::Drive(client) => client.list(&target.folder)?,
        };
        target.candidates = items
            .into_iter()
            .filter(|(name, _)| checksum(name).is_some())
            .collect();
        Ok(())
    }

    /// Recheck a selected candidate's exact bytes, decrypt and validate before saving ciphertext.
    pub fn download(&self, target: &Target, keys: &Keys, name: &str, path: &Path) -> Result<()> {
        let expected = checksum(name).ok_or("invalid_request")?;
        let id = target
            .history
            .iter()
            .find(|item| filename(item) == name)
            .map(|item| &item.id)
            .or_else(|| target.candidates.get(name))
            .ok_or("invalid_request")?;
        let data = match self {
            Self::Dav(client) => client.get(name)?.map(|reply| reply.into_body()),
            Self::Drive(client) => client.read(&target.folder, id, name)?,
        }
        .ok_or("remote_missing")?;
        if digest(&data) != expected {
            return Err("remote_incomplete");
        }
        keys.verify_copy(&data)?;
        write(path, &data, false)
    }

    /// Rotation applies only to versions this enrollment actually published.
    fn retire(&self, target: &Target, version: &Version) -> Result<()> {
        let name = filename(version);
        match self {
            Self::Dav(client) => client.retire(&name, &version.digest)?,
            Self::Drive(client) => {
                if let Some(data) = client.read(&target.folder, &version.id, &name)? {
                    if digest(&data) != version.digest {
                        return Err("remote_incomplete");
                    }
                    client.delete(&version.id)?;
                }
            }
        }
        Ok(())
    }

    /// Persist the newest verified version before deleting any old version.
    fn prune(&self, target: &mut Target) -> Result<()> {
        if !target.qualified && matches!(self, Self::Dav(_)) {
            return Ok(());
        }
        let keep = retention::keep(&target.history, &target.policy);
        let mut retired = vec![];
        for item in &target.history {
            if !keep.contains(item.id.as_str()) {
                self.retire(target, item)?;
                retired.push(item.id.clone());
            }
        }
        target.history.retain(|v| !retired.contains(&v.id));
        Ok(())
    }

    /// Confirm provider identity and round-trip equality before advancing local history.
    fn publish(&self, target: &mut Target, version: &Version, sealed: &[u8]) -> Result<()> {
        let name = filename(version);
        match self {
            Self::Dav(client) => client.append(&name, sealed)?,
            Self::Drive(client) => client.append(&target.folder, &version.id, &name, sealed)?,
        }
        target.history.push(version.clone());
        target.pending = None;
        target.failure = None;
        Ok(())
    }
}

/// The registry captures only committed local bytes. Encryption and network I/O run off-thread.
pub(super) struct Capture {
    /// Original source head even if local edits continue during delivery.
    source: Source,
    /// Absent on retry, when encrypted bytes already exist in the private queue.
    bytes: Option<Zeroizing<Vec<u8>>>,
    /// Staging key never passed to a provider.
    keys: Keys,
    /// Repository binding for cryptographic verification.
    repo: String,
    /// Manual versions never expire.
    manual: bool,
}

impl Capture {
    /// An absent key refuses the job before provider authentication or a single network request.
    pub fn take(owner: &mut Owner, target: &Target, source: Source, manual: bool) -> Result<Self> {
        let keys = owner.keys()?.clone();
        let bytes = if target.pending.is_none() {
            Some(owner.bytes()?)
        } else {
            None
        };
        Ok(Self {
            source,
            bytes,
            keys,
            repo: owner.identity().0.to_owned(),
            manual,
        })
    }

    /// Reuse a previous attempt exactly. Never stage unencrypted bytes on disk.
    fn prepare(&self, target: &Target, dir: &Path) -> Result<(Vec<u8>, Version)> {
        let (sealed, version) = match (&self.bytes, &target.pending) {
            (Some(raw), None) => {
                let sealed = self.keys.encrypt(raw)?;
                let version = Version {
                    id: Uuid::new_v4().to_string(),
                    source: self.source.clone(),
                    digest: digest(&sealed),
                    manual: self.manual,
                    pinned: false,
                };
                (sealed, version)
            }
            (None, Some(saved)) => (
                fs::read(dir.join("pending")).map_err(|_| "remote_incomplete")?,
                saved.clone(),
            ),
            _ => return Err("remote_incomplete"),
        };
        let check = self.keys.verify_copy(&sealed)?;
        if check["repositoryId"] != self.repo
            || check["revision"] != version.source.revision
            || digest(&sealed) != version.digest
        {
            return Err("remote_incomplete");
        }
        Ok((sealed, version))
    }

    /// Durably checkpoint the assigned ID and ciphertext before any transfer can start.
    pub fn deliver(
        self,
        connect: impl FnOnce(&Target) -> Result<Store>,
        dir: &Path,
        target: &mut Target,
    ) -> Result<()> {
        let (sealed, mut version) = self.prepare(target, dir)?;
        let store = connect(target)?;
        if target.pending.is_none() {
            if let Store::Drive(drive) = &store {
                version.id = drive.allocate()?
            }
            write(&dir.join("pending"), &sealed, true)?;
            target.pending = Some(version.clone());
            target.save(dir)?;
        }
        store.publish(target, &version, &sealed)?;
        target.next = target.policy.next(self.source.time)?;
        target.save(dir)?;
        let _ = fs::remove_file(dir.join("pending"));
        store.prune(target)?;
        target.save(dir)
    }
}
