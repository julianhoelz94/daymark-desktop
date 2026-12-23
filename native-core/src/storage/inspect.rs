//! Validate a Daymark database before trusting stored records or opening a writer.

use super::schema::{LATEST, MARKER, STEPS};
use crate::{DbResult, Result};
use rusqlite::{Connection, Error, ErrorCode};
use sha2::{Digest, Sha256};
use uuid::{Uuid, Variant, Version};

/// Logical identity and open capabilities read from the validated file.
#[derive(PartialEq)]
pub(super) struct Header {
    /// Repository UUID.
    pub repository: String,
    /// History UUID.
    pub history: String,
    /// Format version of this physical artifact.
    pub version: i64,
    /// Minimum required reading capability.
    reader: i64,
    /// Minimum required writing capability.
    writer: i64,
    /// Unknown reader feature bits require a different reader.
    read_features: i64,
    /// Unknown writer bits prevent writes and upgrades.
    write_features: i64,
}

impl Header {
    /// Authorize a current writer or the migration of a known older schema.
    pub(super) fn supports_writer(&self) -> bool {
        self.version <= LATEST && self.writer <= LATEST && self.write_features == 0
    }

    /// Reject inconsistent or unsupported metadata before reading document content.
    fn validate(&self, user_version: i64) -> Result<()> {
        if self.reader > LATEST || self.read_features != 0 {
            return Err("incompatible_reader");
        }
        if self.version != user_version || !valid_id(&self.repository) || !valid_id(&self.history) {
            return Err("corrupt");
        }
        Ok(())
    }
}

/// Preserve a real SQLite lock denial separately from an unreadable database.
pub(super) fn failure(error: Error) -> &'static str {
    match error.sqlite_error_code() {
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => "locked",
        _ => "corrupt",
    }
}

/// Check the variant as well as the version and canonical lowercase spelling.
pub(crate) fn valid_id(id: &str) -> bool {
    Uuid::try_parse(id).is_ok_and(|value| {
        value.get_variant() == Variant::RFC4122
            && value.get_version() == Some(Version::Random)
            && value.to_string() == id
    })
}

/// Read identifiers and required features without accepting any renderer-provided IDs.
pub(super) fn header(db: &Connection) -> Result<Header> {
    db.query_row(
        "SELECT repository_id,history_id,schema_version,min_reader,min_writer,
                reader_features,writer_features FROM repository",
        [],
        |row| {
            Ok(Header {
                repository: row.get(0)?,
                history: row.get(1)?,
                version: row.get(2)?,
                reader: row.get(3)?,
                writer: row.get(4)?,
                read_features: row.get(5)?,
                write_features: row.get(6)?,
            })
        },
    )
    .map_err(failure)
}

/// Return the lowercase SHA-256 digest of a migration or embedded file.
pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Compare complete definitions, including indexes, views and triggers.
fn inventory(db: &Connection) -> Result<Vec<(String, String)>> {
    let mut statement = db
        .prepare("SELECT name,coalesce(sql,'') FROM sqlite_schema ORDER BY name")
        .map_err(failure)?;
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failure)?
        .collect::<rusqlite::Result<_>>()
        .map_err(failure)
}

/// Permit a newer reader-compatible version only if its projection is known.
fn check_schema(db: &Connection, version: i64) -> Result<()> {
    let reference = Connection::open_in_memory().db()?;
    for sql in STEPS.iter().take(version as usize) {
        reference.execute_batch(sql).db()?;
    }
    if inventory(db)? != inventory(&reference)? {
        return Err(if version > LATEST {
            "incompatible_reader"
        } else {
            "corrupt"
        });
    }
    let mut statement = db
        .prepare("SELECT version,checksum FROM schema_history ORDER BY version")
        .map_err(failure)?;
    let mut rows = statement.query([]).map_err(failure)?;
    let mut step = 0;
    while let Some(row) = rows.next().map_err(failure)? {
        step += 1;
        let hash: String = row.get(1).map_err(failure)?;
        if row.get::<_, i64>(0).map_err(failure)? != step || hash.len() != 64 {
            return Err("corrupt");
        }
        if step <= LATEST && digest(STEPS[step as usize - 1].as_bytes()) != hash {
            return Err("corrupt");
        }
    }
    if step != version {
        return Err("corrupt");
    }
    Ok(())
}

/// Reject broken references, incomplete revision chains or missing occurrence targets.
fn check_relations(db: &Connection) -> Result<()> {
    let integrity: String = db
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(failure)?;
    let broken: bool = db
        .query_row(include_str!("integrity.sql"), [], |row| row.get(0))
        .map_err(failure)?;
    if integrity != "ok" || broken {
        return Err("corrupt");
    }
    Ok(())
}

/// Check canonical UUIDs on all record, activity and retry identifiers.
/// Foreign keys cover references to these identifiers in other tables.
fn check_ids(db: &Connection) -> Result<()> {
    let mut statement=db.prepare(
        "SELECT id FROM topic UNION ALL SELECT id FROM meeting
         UNION ALL SELECT id FROM point UNION ALL SELECT id FROM reply
         UNION ALL SELECT id FROM task UNION ALL SELECT id FROM occurrence
         UNION ALL SELECT id FROM meeting_task UNION ALL SELECT id FROM resource
         UNION ALL SELECT change_id FROM change_record UNION ALL SELECT affected_id FROM change_record
         UNION ALL SELECT mutation_id FROM mutation_receipt"
    ).map_err(failure)?;
    let mut rows = statement.query([]).map_err(failure)?;
    while let Some(row) = rows.next().map_err(failure)? {
        let id: String = row.get(0).map_err(failure)?;
        if !valid_id(&id) {
            return Err("corrupt");
        }
    }
    Ok(())
}

/// Verify every stored blob independently even when the file has no live resource link.
fn check_resources(db: &Connection) -> Result<()> {
    let mut statement = db
        .prepare("SELECT hash,bytes FROM resource_blob")
        .map_err(failure)?;
    let mut rows = statement.query([]).map_err(failure)?;
    while let Some(row) = rows.next().map_err(failure)? {
        let hash: String = row.get(0).map_err(failure)?;
        let bytes = row
            .get_ref(1)
            .map_err(failure)?
            .as_blob()
            .map_err(|_| "corrupt")?;
        if digest(bytes) != hash {
            return Err("corrupt");
        }
    }
    Ok(())
}

/// Recheck SQLite integrity, schema history, relationships and all resource hashes.
///
/// # Errors
/// Rejects unrecognized, unreadable, inconsistent or locked files.
pub fn verify(db: &Connection) -> Result<()> {
    inspect(db).map(|_| ())
}

/// Probe safely before granting a live connection or publishing an artifact.
pub(super) fn inspect(db: &Connection) -> Result<Header> {
    db.pragma_update(None, "trusted_schema", false).db()?;
    let marker: i64 = db
        .query_row("PRAGMA application_id", [], |row| row.get(0))
        .map_err(failure)?;
    if marker != MARKER {
        return Err("unsupported_format");
    }
    let user_version: i64 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(failure)?;
    check_schema(db, user_version)?;
    let metadata = header(db)?;
    metadata.validate(user_version)?;
    check_relations(db)?;
    if user_version >= 3 {
        check_details(db)?;
    }
    if user_version >= 5 {
        check_inbox(db)?;
    }
    check_ids(db)?;
    check_resources(db)?;
    Ok(metadata)
}

/// Check calendar values and local trial provenance before any device-state lookup.
fn check_details(db: &Connection) -> Result<()> {
    let bad: bool = db
        .query_row(
            "SELECT
        EXISTS(SELECT 1 FROM meeting WHERE day IS NOT NULL AND
                (date(day,'+0 days') IS NOT day OR substr(day,1,4)='0000'))
        OR EXISTS(SELECT 1 FROM task WHERE priority NOT BETWEEN 0 AND 3)
        OR (SELECT count(*) FROM trial_batch)>1
        OR EXISTS(SELECT 1 FROM trial_batch WHERE batch_id='' OR generator<>1 OR initial_revision<1
            OR length(seed)<>32 OR seed GLOB '*[^0-9a-f]*'
            OR date(anchor,'+0 days') IS NOT anchor OR substr(anchor,1,4)='0000')",
            [],
            |row| row.get(0),
        )
        .map_err(failure)?;
    let id: String = db
        .query_row(
            "SELECT coalesce((SELECT batch_id FROM trial_batch),'')",
            [],
            |row| row.get(0),
        )
        .map_err(failure)?;
    if bad || (!id.is_empty() && !valid_id(&id)) {
        return Err("corrupt");
    }
    Ok(())
}

/// An origin can become unavailable, but stored references must remain canonical UUIDs.
/// Use Rust's Unicode-aware blank check even for rows written by another installation.
fn check_inbox(db: &Connection) -> Result<()> {
    let mut statement = db
        .prepare("SELECT id,origin_id,filed_id,body FROM inbox")
        .map_err(failure)?;
    let mut rows = statement.query([]).map_err(failure)?;
    while let Some(row) = rows.next().map_err(failure)? {
        let id: String = row.get(0).map_err(failure)?;
        let origin: Option<String> = row.get(1).map_err(failure)?;
        let filed: Option<String> = row.get(2).map_err(failure)?;
        let body: String = row.get(3).map_err(failure)?;
        if !valid_id(&id)
            || origin.as_deref().is_some_and(|id| !valid_id(id))
            || filed.as_deref().is_some_and(|id| !valid_id(id))
            || body.trim().is_empty()
        {
            return Err("corrupt");
        }
    }
    Ok(())
}
