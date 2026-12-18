//! Versioned, ordered row changes over an authenticated provider channel.
use super::{BAD, IDENTITY, LIMIT, journal};
use crate::{
    DbResult, Result,
    storage::{self, Owner},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

/// One row or the complete set of assignments for an occurrence. Null denotes absence.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Row {
    /// Allowlisted logical table.
    pub table: String,
    /// Prior fields.
    pub before: Value,
    /// Submitted fields.
    pub after: Value,
}

impl Row {
    /// Prefer the live key, including for a subsequent reversal.
    pub fn item(&self) -> &Value {
        if self.after.is_null() {
            &self.before
        } else {
            &self.after
        }
    }
    /// Inverse for explicit conflict resolutions.
    pub fn inverse(&self) -> Self {
        Self {
            table: self.table.clone(),
            before: self.after.clone(),
            after: self.before.clone(),
        }
    }
}

/// A change is identified by its origin, independent of the receiver's local revision.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    /// Stable origin change UUID.
    pub id: String,
    /// Installation UUID.
    pub device: String,
    /// Original action name.
    pub action: String,
    /// Stable record UUID for navigation.
    pub target: String,
    /// Origin revision before the edit.
    pub base: i64,
    /// Atomic, ordered deltas.
    pub rows: Vec<Row>,
    /// Competing change IDs covered by a checked resolution.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolves: Vec<String>,
    /// Second acceptable input only for a checked "keep both drafts" decision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternative: Option<Value>,
}

/// A snapshot of immutable actions. Transport encryption and authorization are external.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Packet {
    /// Wire format version.
    protocol: u8,
    /// Required repository migration.
    schema: u32,
    /// Repository UUID.
    repository: String,
    /// Immutable branch UUID.
    history: String,
    /// Shared pre-journal history. A different prefix requires explicit recovery.
    prefix: Vec<String>,
    /// Receipt order survives reordering and filtering by a provider.
    pub order: Vec<String>,
    /// Prior competing actions observed by this relay, separate from immutable origin content.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub held: BTreeMap<String, Vec<String>>,
    /// Records included in this delivery.
    pub changes: Vec<Change>,
    /// Base64 bytes identified by lowercase SHA-256.
    pub blobs: BTreeMap<String, String>,
}

/// A relay saw these groups concurrently, even though its local journal lists one first.
/// Include closed conflicts so a later decision replays against the same alternatives.
fn held(db: &Connection) -> Result<BTreeMap<String, Vec<String>>> {
    let mut statement = db
        .prepare(
            "SELECT mutation_id,result->'blocked' FROM mutation_receipt
         WHERE request->>'kind'='reconcile.v1' AND json_array_length(result,'$.blocked')>0",
        )
        .db()?;
    let mut rows = statement.query([]).db()?;
    let mut conflicts = BTreeMap::new();
    while let Some(row) = rows.next().db()? {
        let value: String = row.get(1).db()?;
        conflicts.insert(
            row.get(0).db()?,
            serde_json::from_str(&value).map_err(|_| BAD)?,
        );
    }
    Ok(conflicts)
}

/// Collect the ordered identities that predate recording row deltas.
fn prefix(db: &Connection) -> Result<Vec<String>> {
    db.prepare(
        "SELECT change_id FROM revision JOIN change_record USING(change_id)
        LEFT JOIN timeline_event USING(revision)
        WHERE timeline_event.revision IS NULL AND operation NOT IN ('reconcile','workflow')
        ORDER BY revision.revision",
    )
    .db()?
    .query_map([], |r| r.get(0))
    .db()?
    .collect::<rusqlite::Result<_>>()
    .db()
}

/// Only content referenced by exported records can enter a packet.
fn collect(db: &Connection, changes: &[Change]) -> Result<BTreeMap<String, String>> {
    let mut output = BTreeMap::new();
    let mut read = db
        .prepare("SELECT bytes FROM resource_blob WHERE hash=?")
        .db()?;
    for row in changes
        .iter()
        .flat_map(|change| &change.rows)
        .filter(|row| row.table == "resource")
    {
        let hash = row.item()["hash"].as_str().ok_or(BAD)?;
        if !output.contains_key(hash) {
            let bytes: Vec<u8> = read.query_row([hash], |r| r.get(0)).db()?;
            if digest(&bytes) != hash {
                return Err("corrupt");
            }
            output.insert(hash.to_owned(), STANDARD.encode(bytes));
        }
    }
    Ok(output)
}

/// Opaque stable fingerprint, never used as an encryption key.
pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Never reinterpret an Inbox action or an unknown table as a legacy mutation.
fn legacy_change(change: &Change) -> bool {
    !change.action.starts_with("inbox.")
        && change
            .rows
            .iter()
            .all(|row| crate::meetings::timeline::journal::legacy_table(&row.table))
}

impl Packet {
    /// Collect all portable changes and referenced immutable attachments.
    pub fn from_owner(owner: &mut Owner) -> Result<Self> {
        let (repository, history) = owner.identity();
        let mut packet = Self {
            protocol: 1,
            schema: owner.schema_version(),
            repository: repository.to_owned(),
            history: history.to_owned(),
            prefix: vec![],
            order: vec![],
            held: BTreeMap::new(),
            changes: vec![],
            blobs: BTreeMap::new(),
        };
        if packet.schema != storage::LATEST as u32 {
            return Err(IDENTITY);
        }
        let db = owner.connection(false)?;
        packet.prefix = prefix(db)?;
        packet.held = held(db)?;
        packet.changes = journal::actions(db)?;
        packet.order = packet.changes.iter().map(|c| c.id.clone()).collect();
        packet.blobs = collect(db, &packet.changes)?;
        Ok(packet)
    }

    /// Check wire bounds and reject duplicate or unknown identities before writing anything.
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > LIMIT {
            return Err(BAD);
        }
        let packet: Self = serde_json::from_slice(bytes).map_err(|_| BAD)?;
        if packet.protocol != 1 || !matches!(packet.schema, 4 | 5) {
            return Err(IDENTITY);
        }
        let index = packet.positions();
        let mut sent = BTreeSet::new();
        if index.len() != packet.order.len() || index.len() > 100_000 {
            return Err(BAD);
        }
        for c in &packet.changes {
            if packet.schema == 4 && !legacy_change(c) {
                return Err(IDENTITY);
            }
            if !index.contains_key(&c.id) || !sent.insert(&c.id) || !c.valid() {
                return Err(BAD);
            }
        }
        packet.check_held(&index)?;
        Ok(packet)
    }

    /// Index the complete manifest, including changes already delivered by a provider.
    pub fn positions(&self) -> BTreeMap<&String, usize> {
        self.order
            .iter()
            .enumerate()
            .map(|(i, id)| (id, i))
            .collect()
    }

    /// A relay can request a comparison only against distinct, earlier, known origin IDs.
    fn check_held(&self, positions: &BTreeMap<&String, usize>) -> Result<()> {
        for (id, prior) in &self.held {
            let index = positions.get(id).ok_or(BAD)?;
            let mut seen = BTreeSet::new();
            if prior.is_empty()
                || prior.len() > *index
                || prior.iter().any(|key| {
                    !seen.insert(key) || positions.get(key).is_none_or(|position| position >= index)
                })
            {
                return Err(BAD);
            }
        }
        Ok(())
    }

    /// Bind identity, common history and every omitted change to the selected repository.
    pub fn check(&self, owner: &mut Owner) -> Result<()> {
        if owner.schema_version() != storage::LATEST as u32
            || owner.identity() != (&self.repository, &self.history)
            || self.prefix != prefix(owner.connection(false)?)?
        {
            return Err(IDENTITY);
        }
        Ok(())
    }

    /// Require every missing ID to be present in this delivery and all repeats to match.
    pub fn unseen(&self, known: &[Change]) -> Result<Vec<Change>> {
        let sent = self
            .changes
            .iter()
            .map(|c| (&c.id, c))
            .collect::<BTreeMap<_, _>>();
        let local = known.iter().map(|c| (&c.id, c)).collect::<BTreeMap<_, _>>();
        let mut pending = Vec::new();
        for id in &self.order {
            match (local.get(id), sent.get(id)) {
                (Some(a), Some(b)) if a != b => return Err(BAD),
                (Some(_), _) => {}
                (None, Some(change)) => pending.push((**change).clone()),
                (None, None) => return Err("sync_missing_base"),
            }
        }
        if !local.is_empty()
            && !self.order.is_empty()
            && !self.order.iter().any(|id| local.contains_key(id))
        {
            return Err("sync_missing_base");
        }
        Ok(pending)
    }

    /// Verify all incoming bytes before linking them, including deferred proposals.
    pub fn attachments(&self, db: &Transaction<'_>) -> Result<()> {
        let wanted = self
            .changes
            .iter()
            .flat_map(|c| &c.rows)
            .filter(|r| r.table == "resource")
            .filter_map(|r| r.item()["hash"].as_str())
            .collect::<BTreeSet<_>>();
        for (hash, encoded) in &self.blobs {
            let bytes = STANDARD.decode(encoded).map_err(|_| BAD)?;
            if !wanted.contains(hash.as_str()) || digest(&bytes) != *hash {
                return Err(BAD);
            }
            db.execute(
                "INSERT INTO resource_blob(hash,bytes,length) VALUES(?1,?2,length(?2))
                ON CONFLICT(hash) DO NOTHING",
                (hash, bytes),
            )
            .db()?;
        }
        let mut read = db
            .prepare("SELECT bytes FROM resource_blob WHERE hash=?")
            .db()?;
        for hash in wanted {
            let bytes: Vec<u8> = read.query_row([hash], |r| r.get(0)).map_err(|_| BAD)?;
            if digest(&bytes) != hash {
                return Err(BAD);
            }
        }
        Ok(())
    }
}

impl Change {
    /// Require bounded action keys and real record IDs instead of arbitrary paths or SQL.
    fn valid(&self) -> bool {
        (0..9_007_199_254_740_991).contains(&self.base)
            && (self.resolves.is_empty() == (self.action != "reconcile.resolve"))
            && (self.alternative.is_none() || self.rows.len() == 1 && !self.resolves.is_empty())
            && self.rows.len() <= 100_000
            && self.action.len() <= 100
            && self
                .action
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_'))
            && [&self.id, &self.target, &self.device]
                .into_iter()
                .chain(self.resolves.iter())
                .all(|id| storage::valid_id(id))
    }
}
