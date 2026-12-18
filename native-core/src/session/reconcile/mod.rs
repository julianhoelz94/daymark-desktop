//! Transport-independent offline reconciliation. Only authenticated native providers supply bytes.
mod cleanup;
mod decisions;
mod exchange;
mod journal;
mod merge;
mod profile;
mod rows;
mod state;
mod wire;

use super::{Choice, Sessions};
use crate::{
    Result,
    storage::{self, Owner},
};
pub use profile::{acknowledge, active, baseline, disconnect, downloads, failed, pair, switching};
use serde::Deserialize;
use serde_json::Value;
pub use state::status;
use wire::Packet;

/// Do not echo peer-controlled content through an error message.
const BAD: &str = "sync_invalid";
/// A fresh pairing review is required for an incompatible endpoint.
const IDENTITY: &str = "sync_identity";
/// Hard limit on a complete encoded transfer.
const LIMIT: usize = 768 * 1024 * 1024;

/// Serialize a complete journal and verified attachment bytes for native provider encryption.
///
/// # Errors
/// Rejects an incompatible file, corrupted journal or oversized packet.
pub fn outbound(owner: &mut Owner) -> Result<Vec<u8>> {
    let data = serde_json::to_vec(&Packet::from_owner(owner)?).map_err(|_| BAD)?;
    if data.len() > LIMIT {
        return Err(BAD);
    }
    Ok(data)
}

/// List stable delivery identities independently of encryption randomness.
///
/// # Errors
/// Rejects malformed or unsupported messages.
pub fn ids(data: &[u8]) -> Result<Vec<String>> {
    Ok(Packet::parse(data)?.order)
}

/// Apply a validated delivery at most once, retaining unresolved work through restart.
///
/// # Errors
/// A missing base, bad identity, invalid attachment or write failure cannot advance a cursor.
pub fn inbound(owner: &mut Owner, data: &[u8]) -> Result<Value> {
    apply(owner, Packet::parse(data)?)
}

/// A full-file provider must not confirm an incremental packet using local rows or blobs
/// to fill its omissions. Remember a successful read even when the next write loses a race.
pub(super) fn receive_snapshot(
    owner: &mut Owner,
    root: &std::path::Path,
    provider: &str,
    data: &[u8],
) -> Result<bool> {
    let packet = Packet::parse(data)?;
    if packet.changes.len() != packet.order.len() {
        return Err("sync_missing_base");
    }
    for row in packet
        .changes
        .iter()
        .flat_map(|c| &c.rows)
        .filter(|r| r.table == "resource")
    {
        if !packet
            .blobs
            .contains_key(row.item()["hash"].as_str().ok_or(BAD)?)
        {
            return Err("sync_missing_base");
        }
    }
    let ids = packet
        .order
        .iter()
        .collect::<std::collections::BTreeSet<_>>();
    let (_, prior) = baseline(owner, root)?;
    if !prior.iter().all(|id| ids.contains(id)) {
        return Err("sync_missing_base");
    }
    let received = ids.len();
    apply(owner, packet)?;
    acknowledge(owner, root, provider, data)?;
    Ok(journal::ids(owner.connection(false)?)?.len() == received)
}

/// Persist only committed new actions. A verified replay must not rewrite a protected file.
fn apply(owner: &mut Owner, packet: Packet) -> Result<Value> {
    packet.check(owner)?;
    let report = exchange::receive(owner.connection(true)?, packet)?;
    if report["received"] != 0 {
        owner.persist()?;
    }
    Ok(report)
}

/// No renderer-supplied path, peer content or revision values may become a row edit.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    /// Read device state and durable proposals.
    Status {},
    /// Choose a previously received proposal at its exact checked revision.
    Resolve {
        /// Stable remote change identity.
        id: String,
        /// Revision visible at review time.
        expected_revision: i64,
        /// Only a locally defined preference.
        choice: decisions::Choice,
    },
}

impl Sessions {
    /// Accept an authenticated native delivery for the current writable binding.
    ///
    /// # Errors
    /// Rejects unbound windows, malformed proposals or storage errors.
    pub fn receive(&mut self, label: &str, data: &[u8]) -> Result<Value> {
        inbound(self.owner(label)?, data)
    }

    /// Expose read-only status and deliberate conflict decisions to the webview.
    pub(super) fn reconcile(
        &mut self,
        label: &str,
        command: &Value,
        _choice: Choice<'_>,
    ) -> Result<Value> {
        let input: Request =
            serde_json::from_value(command.clone()).map_err(|_| "invalid_request")?;
        let root = self.schedule_root.clone().ok_or("sync_unavailable")?;
        let owner = self.owner(label)?;
        if let Request::Resolve {
            id,
            expected_revision,
            choice,
        } = input
        {
            if !storage::valid_id(&id) {
                return Err("invalid_request");
            }
            exchange::resolve(owner.connection(true)?, &id, expected_revision, choice)?;
            owner.persist()?;
        }
        status(owner, &root)
    }
}
