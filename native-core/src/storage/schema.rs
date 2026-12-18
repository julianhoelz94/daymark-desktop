//! Five immutable schema steps, with exclusive initialization and candidate-only upgrades.

use super::inspect::{digest, inspect};
use crate::{DbResult, Result};
use rusqlite::Connection;
use uuid::Uuid;

/// Big-endian SQLite application ID containing the ASCII letters DMRK.
pub(super) const MARKER: i64 = 0x444d524b;

/// SQL bytes define both the expected inventory and the recorded checksum.
pub(super) const STEPS: [&str; 5] = [
    include_str!("v1.sql"),
    include_str!("v2.sql"),
    include_str!("v3.sql"),
    concat!(
        include_str!("../meetings/taskflow.sql"),
        "\n",
        include_str!("../meetings/sessionbook.sql"),
        "\n",
        include_str!("../meetings/resources.sql"),
        "\n",
        include_str!("../meetings/views.sql"),
        "\n",
        include_str!("../meetings/timebook.sql"),
        "\n",
        include_str!("../meetings/timeline.sql"),
        "\n",
        "UPDATE repository SET min_writer=4,min_reader=4;"
    ),
    include_str!("v5.sql"),
];

/// Latest supported schema, reader and writer capability.
pub const LATEST: i64 = STEPS.len() as i64;

/// Record a step only in the same transaction that applies its SQL.
fn apply(db: &Connection, version: i64) -> Result<()> {
    let sql = STEPS[version as usize - 1];
    db.execute_batch(sql).db()?;
    db.execute(
        "INSERT INTO schema_history(version,checksum) VALUES (?1,?2)",
        (version, digest(sql.as_bytes())),
    )
    .db()?;
    db.pragma_update(None, "user_version", version).db()?;
    Ok(())
}

/// Create a synthetic legacy fixture in an empty database.
///
/// # Errors
/// Returns a storage failure if initialization cannot commit.
pub fn initialize_v1(db: &mut Connection) -> Result<()> {
    initialize(db, 1)
}

/// Build a pre-pilot repository to exercise the protected v2 upgrade.
///
/// # Errors
/// Returns a storage failure if initialization cannot commit.
pub fn initialize_v2(db: &mut Connection) -> Result<()> {
    initialize(db, 2)
}

/// Create the IDs, every requested step and initial revision atomically.
pub(super) fn initialize(db: &mut Connection, version: i64) -> Result<()> {
    let tx = db.transaction().db()?;
    tx.pragma_update(None, "application_id", MARKER).db()?;
    for step in 1..=version {
        apply(&tx, step)?;
    }
    tx.execute("INSERT INTO revision(revision) VALUES (0)", [])
        .db()?;
    tx.execute("INSERT INTO repository(repository_id,history_id,head_revision,schema_version,min_writer,min_reader) VALUES (?1,?2,0,?3,CASE WHEN ?3>=3 THEN ?3 ELSE 1 END,CASE WHEN ?3>=4 THEN ?3 ELSE 1 END)",
        (Uuid::new_v4().to_string(), Uuid::new_v4().to_string(), version)).db()?;
    tx.commit().db()
}

/// Upgrade an isolated working candidate after the caller has verified its safety copy.
///
/// # Errors
/// Rejects invalid or incompatible metadata. Any failure rolls back the entire step.
pub fn upgrade(db: &mut Connection) -> Result<()> {
    let tx = db.transaction().db()?;
    let header = inspect(&tx)?;
    if !header.supports_writer() {
        return Err("read_only");
    }
    for step in header.version + 1..=LATEST {
        apply(&tx, step)?;
        tx.execute("UPDATE repository SET schema_version=?1", [step])
            .db()?;
    }
    inspect(&tx)?;
    tx.commit().db()
}

/// Create a pre-workflow repository to exercise immutable v3 reads and upgrades.
///
/// # Errors
/// Returns an error if the empty database cannot be initialized atomically.
pub fn initialize_v3(db: &mut Connection) -> Result<()> {
    initialize(db, 3)
}

/// Create a pre-Inbox repository for ordinary and protected v4 migration checks.
///
/// # Errors
/// Returns a storage failure if initialization cannot commit.
pub fn initialize_v4(db: &mut Connection) -> Result<()> {
    initialize(db, 4)
}
