//! Device-only configuration and idempotent retry journal, outside the user's repository.
use super::{Dav, digest, drive::Drive, http::Net, oauth::Client};
use crate::{
    Result,
    session::{
        schedule::catalog::{Policy, Version},
        vault,
    },
    storage::Owner,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;
use zeroize::Zeroizing;

/// One independently scheduled destination per provider and repository.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Provider {
    /// HTTPS collection, optionally anonymous.
    Dav,
    /// App-visible Google Drive folder.
    Drive,
}

impl Provider {
    /// Stable, nonlocalized wire identifier.
    pub fn name(self) -> &'static str {
        match self {
            Self::Dav => "dav",
            Self::Drive => "drive",
        }
    }

    /// Namespace private files by bound repository identity, never by renderer text.
    pub fn path(self, root: &Path, repo: &str) -> PathBuf {
        root.join("remote")
            .join(digest(repo.as_bytes()))
            .join(self.name())
    }
}

/// A verified provider binding. Cryptographic secrets are held separately by the OS.
#[derive(Deserialize, Serialize)]
pub(super) struct Target {
    /// Canonical URL or unique app folder ID.
    pub folder: String,
    /// Human-readable collection name.
    pub title: String,
    /// DAV username or Drive account email.
    pub account: String,
    /// Drive immutable account identity, empty for DAV.
    pub principal: String,
    /// Connection generation for credentials and pending work.
    nonce: String,
    /// Conditional creation and stale writes were tested on a disposable companion.
    pub qualified: bool,
    /// Scheduled delivery requires a separate explicit opt-in.
    pub automatic: bool,
    /// Legacy schedules have no reviewed source and require fresh approval.
    pub approval: Option<super::schedule::Approval>,
    /// Next UTC check time, milliseconds.
    pub next: u64,
    /// Frequency and retention preferences specific to this connection.
    pub policy: Policy,
    /// Local verified ownership. Discovered foreign versions never enter rotation.
    pub history: Vec<Version>,
    /// Unconfirmed immutable identity bound before the first byte leaves this device.
    pub pending: Option<Version>,
    /// Redacted failure code. Pause unattended retries until a person reviews the failure.
    pub failure: Option<String>,
    /// Explicitly discovered candidates by filename. Never use as deletion authority.
    pub candidates: BTreeMap<String, String>,
}

impl Target {
    /// A successful connection alone never uploads a snapshot.
    pub fn new(
        folder: String,
        title: String,
        account: String,
        principal: String,
        qualified: bool,
    ) -> Result<Self> {
        let policy =
            serde_json::from_value(json!({"daily":14,"weekly":8,"monthly":12,"intervalHours":24}))
                .map_err(|_| "invalid_request")?;
        Ok(Self {
            folder,
            title,
            account,
            principal,
            qualified,
            policy,
            nonce: Uuid::new_v4().to_string(),
            automatic: false,
            approval: None,
            next: 0,
            history: vec![],
            pending: None,
            failure: None,
            candidates: BTreeMap::new(),
        })
    }

    /// Bind credential retrieval to the approved account and endpoint.
    pub fn key(&self) -> String {
        let id = digest(
            format!(
                "{}\0{}\0{}\0{}",
                self.nonce, self.folder, self.account, self.principal
            )
            .as_bytes(),
        );
        format!("remote-{id}")
    }

    /// Each pending Drive ID has its own resumable capability.
    pub fn session(&self) -> String {
        format!("{}-upload", self.key())
    }

    /// Remove device credentials without making any remote request.
    pub fn forget(&self) -> Result<()> {
        if !self.account.is_empty() {
            vault::remove(&self.key())?
        }
        if !self.principal.is_empty()
            && let Some(pending) = &self.pending
        {
            vault::remove(&super::drive::upload_key(&self.session(), &pending.id))?
        }
        Ok(())
    }

    /// Publish this binding only after explicit authorization and a provider check.
    pub fn install(&self, dir: &Path, secret: &str) -> Result<()> {
        if !self.account.is_empty() {
            vault::set(&self.key(), secret)?
        }
        if let Err(error) = self.save(dir) {
            self.forget()?;
            return Err(error);
        }
        Ok(())
    }

    /// Load only the requested destination. A damaged catalog does not authorize reconnection.
    pub fn load(dir: &Path) -> Result<Option<Self>> {
        let bytes = match fs::read(dir.join("catalog.json")) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("storage_error"),
        };
        Ok(Some(
            serde_json::from_slice(&bytes).map_err(|_| "storage_error")?,
        ))
    }

    /// Atomically replace one local catalog at a time.
    pub fn save(&self, dir: &Path) -> Result<()> {
        fs::create_dir_all(dir).map_err(|_| "storage_error")?;
        let bytes = serde_json::to_vec(self).map_err(|_| "storage_error")?;
        write(&dir.join("catalog.json"), &bytes, true)
    }

    /// An opaque consent token changes on every enrollment without disclosing a vault handle.
    pub fn binding(&self) -> String {
        digest(self.key().as_bytes())
    }

    /// Public status contains display data, never provider capabilities.
    pub fn report(&self, provider: Provider, owner: &mut Owner) -> Value {
        let automatic = self.approved(owner);
        let paused = self.automatic && !automatic && owner.keys().is_ok();
        let failure = self
            .failure
            .as_deref()
            .or(paused.then_some("remote_schedule_review"));
        let history:Vec<_>=self.history.iter().rev().map(|v|json!({
            "name":filename(v),"time":v.source.time,"revision":v.source.revision,"manual":v.manual,"pinned":v.pinned
        })).collect();
        let candidates: Vec<_> = self
            .candidates
            .keys()
            .rev()
            .filter(|n| !history.iter().any(|v| v["name"] == **n))
            .collect();
        json!({"provider":provider.name(),"binding":self.binding(),"folder":self.title,"account":self.account,"history":history,
            "qualified":self.qualified,"automatic":automatic,"policy":self.policy,"pending":self.pending.is_some(),
            "failure":failure,"candidates":candidates})
    }

    /// Build a WebDAV channel only for this account and collection.
    pub fn dav(&self, net: Net) -> Result<Dav> {
        let secret = Zeroizing::new(if self.account.is_empty() {
            String::new()
        } else {
            vault::get(&self.key())?
        });
        Dav::new(net, &self.folder, &self.account, &secret)
    }

    /// Reject a refreshed token belonging to another account, even after an email change.
    pub fn drive(&self, net: Net, client: Client) -> Result<Drive> {
        let refresh = Zeroizing::new(vault::get(&self.key())?);
        let token = client.refresh(&net, &refresh)?;
        let drive = Drive::new(net, token, self.session());
        if drive.account()?.0 != self.principal {
            return Err("drive_account");
        }
        Ok(drive)
    }
}

/// Safe publication beside an approved destination. User-selected files never replace anything.
pub(super) fn write(path: &Path, bytes: &[u8], replace: bool) -> Result<()> {
    let mut stage =
        NamedTempFile::new_in(path.parent().ok_or("unsafe_path")?).map_err(|_| "storage_error")?;
    stage.write_all(bytes).map_err(|_| "storage_error")?;
    stage.as_file().sync_all().map_err(|_| "storage_error")?;
    if replace {
        stage.persist(path).map_err(|_| "storage_error")?;
    } else {
        stage.persist_noclobber(path).map_err(|_| "unsafe_path")?;
    }
    Ok(())
}

/// Millisecond dates and immutable IDs permit concurrent devices and equal clocks.
pub(super) fn filename(v: &Version) -> String {
    format!("daymark-{}-{}-{}.daymark", v.source.time, v.id, v.digest)
}

/// Restrict remote discovery to canonical app-created basenames and a complete ciphertext digest.
pub(super) fn checksum(name: &str) -> Option<&str> {
    let (body, hash) = name
        .strip_prefix("daymark-")?
        .strip_suffix(".daymark")?
        .rsplit_once('-')?;
    let (time, id) = body.split_once('-')?;
    time.parse::<u64>().ok()?;
    (hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_hexdigit())
        && !id.is_empty()
        && id.len() <= 256
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
    .then_some(hash)
}
