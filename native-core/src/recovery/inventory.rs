//! Compare stable record identities and values, including unsent changes and retry receipts.

use crate::{DbResult, Result, storage};
use rusqlite::{Connection, Row, types::ValueRef};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::Path;

/// Static projections only. The first one or two columns form each local identity.
const TABLES: &[(&str, usize)] = &[
    ("trial_batch", 1),
    ("topic", 1),
    ("meeting", 1),
    ("point", 1),
    ("reply", 1),
    ("task", 1),
    ("occurrence", 1),
    ("planned_day", 2),
    ("meeting_task", 1),
    ("resource", 1),
    ("resource_blob", 1),
    ("task_resource", 2),
    ("change_record", 1),
    ("revision", 1),
    ("mutation_receipt", 1),
];

/// Domains introduced in schema 4 and later. Earlier snapshots contribute an empty set.
const WORKFLOW: &[(&str, usize)] = &[
    ("inbox", 1),
    ("agenda_template", 1),
    ("point_template", 1),
    ("point_origin", 1),
    ("meeting_series", 1),
    ("task_edge", 1),
    ("task_series", 1),
    ("occurrence_skip", 1),
    ("timeline_event", 1),
    ("timeline_delta", 2),
    ("meeting_done", 1),
    ("recycle", 2),
    ("recycle_policy", 1),
    ("resource_format", 1),
    ("meeting_resource", 2),
    ("note_resource", 2),
    ("goal", 1),
    ("goal_task", 2),
    ("task_estimate", 1),
    ("daily_hours", 1),
    ("hours_reminder", 1),
    ("focus_session", 1),
    ("hours_notice", 2),
];

/// SHA-256, with no user text crossing the comparison boundary.
type Hash = [u8; 32];

/// Preserve ordering for a stable fingerprint regardless of query plan.
type Records = BTreeMap<Hash, Hash>;

/// Include type and length so values, nulls and column boundaries are unambiguous.
fn fingerprint(row: &Row<'_>, columns: usize) -> rusqlite::Result<Hash> {
    let mut hash = Sha256::new();
    for column in 0..columns {
        let value = row.get_ref(column)?;
        match value {
            ValueRef::Null => hash.update([0]),
            ValueRef::Integer(number) => {
                hash.update([1]);
                hash.update(number.to_be_bytes());
            }
            ValueRef::Real(number) => {
                hash.update([2]);
                hash.update(number.to_be_bytes());
            }
            ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
                hash.update([if matches!(value, ValueRef::Text(_)) {
                    3
                } else {
                    4
                }]);
                hash.update((bytes.len() as u64).to_be_bytes());
                hash.update(bytes);
            }
        }
    }
    Ok(hash.finalize().into())
}

/// The history foreign key is validated separately and must change on an independent copy.
fn records(db: &Connection, table: &str, keys: usize, version: i64) -> Result<Records> {
    // Match exactly the v3 defaults and positional backfill without touching the old file.
    let projection = match table {
        "inbox" if version < 5 => return Ok(Records::new()),
        "trial_batch" if version < 3 => return Ok(Records::new()),
        "topic" if version < 3 => "*, '#24766C', 0, rowid",
        "meeting" if version < 3 => "*, NULL, '', ''",
        "point" if version < 3 => "*, rowid",
        "task" if version < 3 => "*, 0, 0, 0",
        "change_record" => "change_id, operation, affected_id, base_revision",
        _ => "*",
    };
    let mut statement = db
        .prepare(&format!("SELECT {projection} FROM {table}"))
        .db()?;
    let columns = statement.column_count();
    statement
        .query_map([], |row| {
            Ok((fingerprint(row, keys)?, fingerprint(row, columns)?))
        })
        .db()?
        .collect::<rusqlite::Result<_>>()
        .db()
}

/// A verified committed revision with all local content, excluding physical layout and indexes.
#[derive(PartialEq, Eq)]
pub(super) struct Inventory {
    /// Logical collection, independent of file name.
    pub repository: String,
    /// Logical history, independent of commit numbering.
    pub history: String,
    /// Portable schema generation.
    pub version: i64,
    /// Last committed local revision.
    pub revision: i64,
    /// Record comparisons by table.
    rows: BTreeMap<&'static str, Records>,
}

impl Inventory {
    /// Verify the schema, foreign keys, integrity, resources and history before selecting rows.
    pub fn read(db: &Connection) -> Result<Self> {
        storage::verify(db)?;
        let (repository, history, version, revision) = db
            .query_row(
                "SELECT repository_id,history_id,schema_version,head_revision FROM repository",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .db()?;
        let mut rows = BTreeMap::new();
        for &(name, keys) in WORKFLOW {
            rows.insert(
                name,
                if version < 4 {
                    Records::new()
                } else {
                    records(db, name, keys, version)?
                },
            );
        }
        for &(name, keys) in TABLES {
            rows.insert(name, records(db, name, keys, version)?);
        }
        Ok(Self {
            repository,
            history,
            version,
            revision,
            rows,
        })
    }

    /// Reject changes made between showing the comparison and accepting it, including no-op receipts.
    pub fn token(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(self.repository.as_bytes());
        hash.update(self.history.as_bytes());
        hash.update(self.version.to_be_bytes());
        hash.update(self.revision.to_be_bytes());
        for (name, records) in &self.rows {
            hash.update(name);
            hash.update((records.len() as u64).to_be_bytes());
            for (key, value) in records {
                hash.update(key);
                hash.update(value);
            }
        }
        format!("{:x}", hash.finalize())
    }

    /// Predict the detached inventory from the original rows before altering the candidate.
    /// Only verified reconciliation records are durable user content in the receipts table.
    pub fn rebind(&mut self, db: &Connection, repository: &str, history: &str) -> Result<()> {
        let mut query = db.prepare(
            "SELECT m.mutation_id,m.request,m.result_revision,json_set(m.result,'$.repositoryId',?1)
             FROM mutation_receipt m
             JOIN revision r ON r.revision=m.result_revision AND r.change_id=m.mutation_id
             JOIN change_record c ON c.change_id=r.change_id
             WHERE c.operation='reconcile' AND m.request->>'kind'='reconcile.v1'",
        ).db()?;
        let proposals = query
            .query_map([repository], |row| {
                Ok((fingerprint(row, 1)?, fingerprint(row, 4)?))
            })
            .db()?
            .collect::<rusqlite::Result<Records>>()
            .db()?;
        self.repository = repository.to_owned();
        self.history = history.to_owned();
        self.rows.insert("mutation_receipt", proposals);
        Ok(())
    }

    /// Describe only verified content, without raw requests, notes, or resource bytes.
    pub fn describe(&self, path: &Path, time: Option<u64>, token: &str) -> Value {
        let counts: BTreeMap<_, _> = self.rows.iter().map(|(k, v)| (k, v.len())).collect();
        json!({
            "repositoryId": self.repository, "historyId": self.history,
            "schemaVersion": self.version, "revision": self.revision,
            "integrity": "verified", "counts": counts, "snapshotTime": time,
            "token": token, "location": path.to_string_lossy(),
        })
    }

    /// Aggregate the effect of replacing current records with the source, not merely count changes.
    pub fn differences(&self, current: &Self) -> Value {
        let mut changes = Vec::new();
        for (name, source) in &self.rows {
            let previous = &current.rows[name];
            let common = source.keys().filter(|k| previous.contains_key(*k)).count();
            let equal = source
                .iter()
                .filter(|(k, v)| previous.get(*k) == Some(*v))
                .count();
            if equal != previous.len() || equal != source.len() {
                changes.push(json!({
                    "table": name, "added": source.len() - common,
                    "removed": previous.len() - common, "changed": common - equal,
                }));
            }
        }
        Value::Array(changes)
    }
}
