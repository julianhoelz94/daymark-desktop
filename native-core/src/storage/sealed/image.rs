//! SQLite serialization and integrity checks for a memory-only working database.
use super::super::{
    Keys, LATEST,
    inspect::{Header, inspect},
    keys::{MAX_BYTES, MAX_CIPHER},
    schema,
};
use crate::{DbResult, Result};
use rusqlite::{Connection, MAIN_DB, config::DbConfig};
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use zeroize::Zeroizing;

/// Decrypt into an isolated SQLite connection. Refuse WAL images even when the key is correct.
pub(super) fn memory(raw: Option<&[u8]>) -> Result<(Connection, Header)> {
    let mut db = Connection::open_in_memory().db()?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .db()?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON;",
    )
    .db()?;
    if let Some(bytes) = raw {
        if bytes.len() > MAX_BYTES
            || bytes.get(..16) != Some(b"SQLite format 3\0")
            || bytes.get(18..20) != Some(&[1, 1])
        {
            return Err("corrupt");
        }
        db.deserialize_read_exact(MAIN_DB, bytes, bytes.len(), false)
            .db()?;
    } else {
        schema::initialize(&mut db, LATEST)?;
    }
    db.execute_batch("PRAGMA journal_mode=MEMORY; PRAGMA secure_delete=ON;")
        .db()?;
    let header = inspect(&db)?;
    if !(4..=LATEST).contains(&header.version) || !header.supports_writer() {
        return Err("incompatible_reader");
    }
    Ok((db, header))
}

/// Bound the image by page size before requesting SQLite's contiguous serialization.
pub(super) fn serialize(db: &mut Connection) -> Result<Zeroizing<Vec<u8>>> {
    let size: i64 = db
        .query_row(
            "SELECT page_size*page_count FROM pragma_page_size,pragma_page_count",
            [],
            |row| row.get(0),
        )
        .db()?;
    if size > MAX_BYTES as i64 {
        return Err("protection_size");
    }
    if !db.is_autocommit() {
        return Err("busy");
    }
    let data = db.serialize(MAIN_DB).db()?;
    Ok(Zeroizing::new(data.to_vec()))
}

/// Read a selected ciphertext with a hard bound even when a file grows while open.
pub(super) fn read(path: &Path) -> Result<Vec<u8>> {
    let file = std::fs::File::open(path).map_err(|_| "storage_error")?;
    if file.metadata().map_err(|_| "storage_error")?.len() > MAX_CIPHER as u64 {
        return Err("protection_size");
    }
    let mut bytes = Vec::new();
    file.take(MAX_CIPHER as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "storage_error")?;
    Ok(bytes)
}

/// Compare all bytes including attachments, then check the restored SQLite structures.
pub(super) fn checked(keys: &Keys, raw: &[u8]) -> Result<Vec<u8>> {
    let ciphertext = keys.encrypt(raw)?;
    let plain = Zeroizing::new(keys.decrypt(&ciphertext)?);
    if plain.as_slice() != raw {
        return Err("corrupt");
    }
    memory(Some(&plain))?;
    Ok(ciphertext)
}

impl Keys {
    /// Verify a protected backup without creating a readable temporary file.
    ///
    /// # Errors
    /// Rejects wrong keys, damaged ciphertext and invalid or unsupported repository content.
    pub fn verify_copy(&self, cipher: &[u8]) -> Result<Value> {
        let plain = Zeroizing::new(self.decrypt(cipher)?);
        let (db, metadata) = memory(Some(&plain))?;
        let revision: i64 = db
            .query_row("SELECT head_revision FROM repository", [], |r| r.get(0))
            .db()?;
        Ok(json!({"repositoryId":metadata.repository,"revision":revision}))
    }
}
