//! Local profile identity, never supplied by a webview.
use crate::{DbResult, Result};
use rusqlite::Connection;
use uuid::Uuid;

/// Bind once per writable connection. Direct offline clients receive an ephemeral identity.
pub(crate) fn ensure(db: &Connection, id: Option<&str>) -> Result<()> {
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS device_identity(id TEXT PRIMARY KEY)")
        .db()?;
    db.execute("INSERT INTO temp.device_identity SELECT ? WHERE NOT EXISTS(SELECT 1 FROM temp.device_identity)",[id.map(str::to_owned).unwrap_or_else(||Uuid::new_v4().to_string())]).db()?;
    Ok(())
}
