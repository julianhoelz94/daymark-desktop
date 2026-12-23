//! Serialize access to one local repository through a uniquely owned SQLite connection.

mod inspect;
mod journal;
mod keys;
mod lock;
mod schema;
mod sealed;

pub(crate) use inspect::valid_id;
pub use inspect::verify;
pub use journal::recover_copy;
pub use keys::Keys;
pub(crate) use keys::passphrase;
pub(crate) use lock::replace_stage;
pub use lock::{LockedFile, check_destination};
pub use schema::{LATEST, initialize_v1, initialize_v2, initialize_v3, initialize_v4, upgrade};
pub(crate) use sealed::{private_copy, sealed_save};

use crate::{DbResult, Result};
use inspect::{Header, header, inspect};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, config::DbConfig};
use std::path::Path;
use std::time::Duration;

/// Permit neither implicit file creation nor URI options supplied by a path.
fn connect(file: &LockedFile, write: bool) -> Result<Connection> {
    file.check()?;
    let db = open_db(file.path(), write)?;
    file.check()?;
    Ok(db)
}

/// Open an existing file without following symlinks. Recovery may use this on a stage only.
pub(crate) fn open_db(path: &Path, write: bool) -> Result<Connection> {
    let mode = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let flags = mode | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_PRIVATE_CACHE;
    let db = Connection::open_with_flags(path, flags).db()?;
    db.busy_timeout(Duration::ZERO).db()?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .db()?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF;
         PRAGMA foreign_keys=ON;
         PRAGMA synchronous=FULL;
         PRAGMA temp_store=MEMORY;",
    )
    .map_err(inspect::failure)?;
    if !db
        .query_row("PRAGMA foreign_keys", [], |row| row.get::<_, bool>(0))
        .db()?
    {
        return Err("storage_error");
    }
    Ok(db)
}

/// Check permission to edit or migrate a validated working copy.
///
/// # Errors
/// Returns the same validation failures as an isolated preview.
pub fn supports_writer(db: &Connection) -> Result<bool> {
    Ok(inspect(db)?.supports_writer())
}

/// A single owner lives behind the host's per-repository mutex. Rust drops fields in
/// declaration order so SQLite releases its statements and handle before the file lease.
pub struct Owner {
    /// The sole connection used to read and commit commands.
    db: Connection,
    /// Lifetime of the operating system lease.
    file: LockedFile,
    /// Validated identifiers and capabilities at open time.
    metadata: Header,
    /// Actual write authority after compatibility, filesystem and copy checks.
    writable: bool,
    /// Whether a non-preview open granted permission to request a protected upgrade.
    upgradeable: bool,
    /// Optional backup/sync credentials, also needed by a protected local file.
    keys: Option<Keys>,
    /// Last authenticated local image. Readable repositories never have one.
    sealed: Option<sealed::Committed>,
}

impl Owner {
    /// Estimate the SQLite snapshot bytes for transfer, including memory-only files.
    ///
    /// # Errors
    /// Reports an unavailable repository or a failed page count query.
    pub(crate) fn snapshot_size(&mut self) -> Result<i64> {
        self.connection(false)?
            .query_row(
                "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
                [],
                |row| row.get(0),
            )
            .db()
    }

    /// Initialize only a new local file with distinct repository and history UUIDs.
    ///
    /// # Errors
    /// Refuses existing files, unsafe paths and any failed schema transaction.
    pub fn create(path: &Path) -> Result<Self> {
        let file = LockedFile::create(path)?;
        let mut db = connect(&file, true)?;
        schema::initialize(&mut db, schema::LATEST)?;
        let metadata = inspect(&db)?;
        Ok(Self {
            db,
            file,
            metadata,
            writable: true,
            upgradeable: false,
            keys: None,
            sealed: None,
        })
    }

    /// Acquire a lease and probe read-only before considering write access.
    ///
    /// # Errors
    /// Rejects missing, busy, damaged or unreadable files without upgrading them.
    pub fn open(path: &Path) -> Result<Self> {
        let mut owner = Self::preview(path)?;
        if owner.metadata.version == schema::LATEST
            && owner.metadata.supports_writer()
            && owner.file.allows_write()
        {
            let mut db = connect(&owner.file, true)?;
            let writable = !db.is_readonly("main").db()?;
            // A non-Daymark SQLite process may already hold a reserved writer lock.
            // Verify a stable snapshot under a reservation, before any mutation.
            let mode = if writable {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            };
            let probe = db
                .transaction_with_behavior(mode)
                .map_err(inspect::failure)?;
            if inspect(&probe)? != owner.metadata {
                return Err("identity_changed");
            }
            probe.rollback().db()?;
            owner.writable = writable;
            owner.db = db;
        }
        owner.upgradeable = owner.metadata.version < LATEST
            && owner.metadata.supports_writer()
            && owner.file.allows_write();
        Ok(owner)
    }

    /// Use a genuinely read-only SQLite handle to examine a closed artifact.
    ///
    /// # Errors
    /// Rejects unsupported versions, damaged records and ambiguous physical ownership.
    pub fn preview(path: &Path) -> Result<Self> {
        let file = LockedFile::open(path)?;
        let db = connect(&file, false)?;
        let metadata = inspect(&db)?;
        Ok(Self {
            db,
            file,
            metadata,
            writable: false,
            upgradeable: false,
            keys: None,
            sealed: None,
        })
    }

    /// Drop any write authority when the host detects a copied repository or history.
    ///
    /// # Errors
    /// A failed downgrade leaves the owner unavailable for writing.
    pub fn restrict(&mut self) -> Result<()> {
        self.writable = false;
        self.upgradeable = false;
        if self.protected() {
            self.db.pragma_update(None, "query_only", true).db()?;
        } else {
            self.db = connect(&self.file, false)?;
        }
        Ok(())
    }

    /// Return the two logical IDs for host-side duplicate detection.
    pub fn identity(&self) -> (&str, &str) {
        (&self.metadata.repository, &self.metadata.history)
    }

    /// Return the canonical location for the host's window registry.
    pub fn path(&self) -> &Path {
        self.file.path()
    }

    /// Return the positive 32-bit SQLite user version validated against the repository.
    pub fn schema_version(&self) -> u32 {
        self.metadata.version as u32
    }

    /// Whether the host may offer a separate, verified upgrade of this older repository.
    pub fn can_upgrade(&self) -> bool {
        self.upgradeable
    }

    /// Whether this owner can accept edits.
    pub fn writable(&self) -> bool {
        self.writable
    }

    /// Borrow the database for one trusted service call while the host holds the mutex.
    ///
    /// # Errors
    /// Refuses writes without authority, changed logical IDs and removed or swapped files.
    pub fn connection(&mut self, write: bool) -> Result<&mut Connection> {
        if self.sealed.as_ref().is_some_and(|s| s.failed) {
            return Err("protected_operation");
        }
        if write && !self.writable {
            return Err("read_only");
        }
        self.file.check()?;
        if header(&self.db)? != self.metadata {
            return Err("identity_changed");
        }
        Ok(&mut self.db)
    }

    /// Close SQLite while retaining the exclusive file lease for a protected replacement.
    ///
    /// # Errors
    /// Returns an error if SQLite cannot close or the bound path has changed.
    pub fn into_lock(self) -> Result<LockedFile> {
        if self.protected() {
            return Err("protected_operation");
        }
        self.db.close().map_err(|_| "storage_error")?;
        self.file.check()?;
        Ok(self.file)
    }
}
