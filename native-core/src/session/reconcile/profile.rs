//! Device-only connection and acknowledgement state. No record text, paths or secret material.
use super::{
    BAD, IDENTITY, journal,
    wire::{Packet, digest},
};
use crate::{DbResult, Result, storage::Owner};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

/// The application may keep editing when this device catalog is unavailable.
const UNAVAILABLE: &str = "sync_unavailable";

/// A durable acknowledgement covers only the exact IDs inspected by the transport.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    /// Immutable branch protects against restored or mismatched local files.
    history: String,
    /// Last explicitly paired provider, retained while disconnected.
    pub method: String,
    /// Only a digest of the opaque destination identity is persisted.
    destination: String,
    /// Disconnect leaves all prior confirmation evidence available for reconnection.
    pub enabled: bool,
    /// Delivery receipts are a set, never a highest-seen revision guess.
    pub confirmed: BTreeSet<String>,
    /// Incoming or echoed actions durable locally but awaiting the next full acknowledgement.
    #[serde(default)]
    pub observed: BTreeSet<String>,
    /// Last observed count where an authenticated method supplies download metadata.
    pub download: Option<u64>,
    /// Last successful confirmation in UTC milliseconds.
    pub time: Option<i64>,
    /// Stable redacted diagnostic, with no endpoint or response body.
    pub error: Option<String>,
}

/// Bind to the exact local file, not just a filename or the inherited logical identity.
fn folder(root: &Path, owner: &Owner) -> PathBuf {
    let key = digest(owner.path().as_os_str().as_encoded_bytes());
    root.join("connections")
        .join(format!("{}-{key}.json", owner.identity().0))
}

impl Profile {
    /// An absent file means the default local-only state, never implicit consent.
    pub fn load(owner: &Owner, root: &Path) -> Result<Self> {
        let file = folder(root, owner);
        let bytes = match fs::read(file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            _ => return Err(UNAVAILABLE),
        };
        let state: Self = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
        if state.history != owner.identity().1 {
            return Err(IDENTITY);
        }
        Ok(state)
    }

    /// Keep a crash during publication from inventing an acknowledgement.
    fn save(&self, owner: &Owner, root: &Path) -> Result<()> {
        let file = folder(root, owner);
        let parent = file.parent().ok_or(UNAVAILABLE)?;
        fs::create_dir_all(parent).map_err(|_| UNAVAILABLE)?;
        let mut stage = NamedTempFile::new_in(parent).map_err(|_| UNAVAILABLE)?;
        let raw = serde_json::to_vec(self).map_err(|_| UNAVAILABLE)?;
        stage.write_all(&raw).map_err(|_| UNAVAILABLE)?;
        stage.as_file().sync_all().map_err(|_| UNAVAILABLE)?;
        stage.persist(file).map_err(|_| UNAVAILABLE)?;
        Ok(())
    }

    /// A restored copy must still contain each prior action, including unconfirmed deliveries.
    fn check_base(&self, present: &BTreeSet<String>) -> Result<()> {
        if self.confirmed.is_subset(present) && self.observed.is_subset(present) {
            return Ok(());
        }
        Err("sync_missing_base")
    }

    /// Require explicit consent for the exact provider before a transport operation.
    fn require(&self, provider: &str) -> Result<()> {
        if !self.enabled || self.method != provider {
            return Err("sync_disconnected");
        }
        Ok(())
    }
}

/// Validate the provider name and hash the endpoint plus non-secret account identity.
fn endpoint(provider: &str, destination: &str) -> Result<String> {
    if !matches!(provider, "webdav" | "hosted") || destination.trim().is_empty() {
        return Err("invalid_request");
    }
    Ok(digest(destination.as_bytes()))
}

/// Check whether the provider must first take a verified local safety copy.
///
/// # Errors
/// Rejects invalid destinations, concurrent live methods and outstanding work on an old connection.
pub fn switching(
    owner: &mut Owner,
    root: &Path,
    provider: &str,
    destination: &str,
) -> Result<bool> {
    let id = endpoint(provider, destination)?;
    let profile = Profile::load(owner, root)?;
    if profile.method.is_empty() || (profile.method == provider && profile.destination == id) {
        return Ok(false);
    }
    if profile.enabled {
        return Err("sync_active");
    }
    let db = owner.connection(true)?;
    let local = journal::ids(db)?.into_iter().collect::<BTreeSet<_>>();
    profile.check_base(&local)?;
    if profile.download.is_some_and(|count| count != 0)
        || !journal::pending(db)?.is_empty()
        || profile.confirmed != local
    {
        return Err("sync_pending");
    }
    Ok(true)
}

/// Enable one reviewed destination after the transport has checked consent and the switch backup.
///
/// # Errors
/// Fails closed for an active competing method, backlog, incompatible file or unavailable catalog.
pub fn pair(owner: &mut Owner, root: &Path, provider: &str, destination: &str) -> Result<()> {
    owner.connection(true)?;
    let mut profile = if switching(owner, root, provider, destination)? {
        Profile::default()
    } else {
        Profile::load(owner, root)?
    };
    profile.history = owner.identity().1.to_owned();
    profile.method = provider.to_owned();
    profile.destination = endpoint(provider, destination)?;
    profile.enabled = true;
    profile.error = None;
    profile.save(owner, root)
}

/// Check ownership of the exact destination and return the validated local action identities.
///
/// # Errors
/// Returns a stable error on identifier changes, inactive sessions or altered destinations.
pub fn active(
    owner: &mut Owner,
    root: &Path,
    provider: &str,
    destination: &str,
) -> Result<BTreeSet<String>> {
    let profile = Profile::load(owner, root)?;
    profile.require(provider)?;
    if profile.destination != endpoint(provider, destination)? {
        return Err(IDENTITY);
    }
    let present = journal::ids(owner.connection(true)?)?
        .into_iter()
        .collect::<BTreeSet<_>>();
    profile.check_base(&present)?;
    Ok(present)
}

/// Mark only the exact uploaded and independently confirmed packet as delivered.
///
/// # Errors
/// Rejects an inactive provider, unknown history, invented IDs or a stale acknowledgement.
pub fn acknowledge(owner: &mut Owner, root: &Path, provider: &str, data: &[u8]) -> Result<()> {
    let mut profile = Profile::load(owner, root)?;
    profile.require(provider)?;
    let sent = Packet::parse(data)?;
    sent.check(owner)?;
    if !sent
        .unseen(&journal::actions(owner.connection(false)?)?)?
        .is_empty()
    {
        return Err(BAD);
    }
    let acknowledged = sent.order.into_iter().collect();
    profile.check_base(&acknowledged)?;
    profile.observed.clear();
    profile.confirmed = acknowledged;
    profile.download = (provider == "hosted").then_some(0);
    profile.time = Some(
        owner
            .connection(false)?
            .query_row(
                "SELECT cast(unixepoch('subsec')*1000 AS INTEGER)",
                [],
                |r| r.get(0),
            )
            .db()?,
    );
    profile.error = None;
    profile.save(owner, root)
}

/// Preserve a short diagnostic only. Local changes and earlier confirmations stay untouched.
///
/// # Errors
/// Refuses a stale provider event, unsafe diagnostic text or an inaccessible device catalog.
pub fn failed(owner: &mut Owner, root: &Path, provider: &str, code: &str) -> Result<()> {
    let mut profile = Profile::load(owner, root)?;
    profile.require(provider)?;
    if code.len() > 64
        || !code
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c == b'_' || c.is_ascii_digit())
    {
        return Err(BAD);
    }
    profile.error = Some(code.to_owned());
    profile.save(owner, root)
}

/// Disable transport without deleting delivery evidence, work or conflict receipts.
///
/// # Errors
/// Rejects a different provider or inaccessible device state.
pub fn disconnect(owner: &mut Owner, root: &Path, provider: &str) -> Result<()> {
    let mut profile = Profile::load(owner, root)?;
    profile.require(provider)?;
    profile.enabled = false;
    profile.save(owner, root)
}

/// Supply the provider's last confirmed membership for server rollback detection.
///
/// # Errors
/// Returns an error if the local confirmation evidence is unavailable or belongs to another history.
pub fn baseline(owner: &mut Owner, root: &Path) -> Result<(bool, Vec<String>)> {
    let profile = Profile::load(owner, root)?;
    Ok((
        profile.time.is_some(),
        profile.confirmed.into_iter().collect(),
    ))
}

/// Save delivered action identities before the provider may publish a newer cursor.
/// An interrupted cursor write can safely repeat the same delivery on the next attempt.
///
/// # Errors
/// Rejects a stale provider notification or inaccessible local profile.
pub fn downloads(
    owner: &Owner,
    root: &Path,
    provider: &str,
    pending: u64,
    delivered: &BTreeSet<String>,
) -> Result<()> {
    let mut profile = Profile::load(owner, root)?;
    profile.require(provider)?;
    profile
        .observed
        .extend(delivered.difference(&profile.confirmed).cloned());
    profile.download = Some(pending);
    profile.save(owner, root)
}
