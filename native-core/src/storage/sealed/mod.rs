//! Optional account-free at-rest protection using age and a memory-only SQLite owner.
mod image;
use super::{Keys, LockedFile, Owner};
use crate::{DbResult, Result};
use rusqlite::backup::Backup;
use serde_json::{Value, json};
use std::{io::Write, path::Path};
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

/// Only ciphertext is cached for rollback after a failed publication.
pub(super) struct Committed {
    /// Exact bytes of the last verified file.
    bytes: Vec<u8>,
    /// Stop further commands if rollback or file verification became impossible.
    pub(super) failed: bool,
}

/// Verify the staged bytes before any atomic rename. Never stage unencrypted content.
fn stage(path: &Path, bytes: &[u8]) -> Result<NamedTempFile> {
    let mut file =
        NamedTempFile::new_in(path.parent().ok_or("unsafe_path")?).map_err(|_| "storage_error")?;
    file.write_all(bytes).map_err(|_| "storage_error")?;
    file.as_file().sync_all().map_err(|_| "storage_error")?;
    if image::read(file.path())? != bytes {
        return Err("storage_error");
    }
    Ok(file)
}

impl Owner {
    /// An encrypted local working file is distinct from a readable one with backup keys.
    pub fn protected(&self) -> bool {
        self.sealed.is_some()
    }

    /// Obtain the window owner's unlocked identities without exposing either secret.
    ///
    /// # Errors
    /// Returns a safe code if no local encryption or backup keys were unlocked.
    pub fn keys(&self) -> Result<&Keys> {
        self.keys.as_ref().ok_or("protection_required")
    }

    /// A readable repository may opt into encrypted backup and sync without conversion.
    pub(crate) fn set_keys(&mut self, keys: Keys) -> Result<()> {
        if self.protected() || !self.writable() {
            return Err("protected_operation");
        }
        self.keys = Some(keys);
        Ok(())
    }

    /// Initialize a fresh database in memory and publish only verified ciphertext.
    pub(crate) fn create_protected(path: &Path, keys: Keys) -> Result<Self> {
        let (mut db, metadata) = image::memory(None)?;
        let bytes = image::checked(&keys, &image::serialize(&mut db)?)?;
        let file = LockedFile::publish(path, stage(path, &bytes)?)?;
        Ok(Self {
            db,
            file,
            metadata,
            writable: true,
            upgradeable: false,
            keys: Some(keys),
            sealed: Some(Committed {
                bytes,
                failed: false,
            }),
        })
    }

    /// Validate the complete encrypted image before permitting a window binding.
    pub(crate) fn unlock(path: &Path, keys: Keys) -> Result<Self> {
        let file = LockedFile::opaque(path)?;
        file.check()?;
        let bytes = image::read(file.path())?;
        let plain = Zeroizing::new(keys.decrypt(&bytes)?);
        let (db, metadata) = image::memory(Some(&plain))?;
        file.check()?;
        let writable = file.allows_write();
        if !writable {
            db.pragma_update(None, "query_only", true).db()?;
        }
        Ok(Self {
            db,
            file,
            metadata,
            writable,
            upgradeable: false,
            keys: Some(keys),
            sealed: Some(Committed {
                bytes,
                failed: false,
            }),
        })
    }

    /// Serialize only the main database. Sensitive temporary buffers are wiped on drop.
    ///
    /// # Errors
    /// Refuses uncommitted transactions, invalid owners and oversized files.
    pub fn bytes(&mut self) -> Result<Zeroizing<Vec<u8>>> {
        image::serialize(self.connection(false)?)
    }

    /// Prepare a protected snapshot for direct transfer or publication.
    ///
    /// # Errors
    /// Never falls back to readable bytes if encryption or independent verification fails.
    pub fn encrypted_bytes(&mut self) -> Result<Vec<u8>> {
        let keys = self.keys()?.clone();
        image::checked(&keys, &self.bytes()?)
    }

    /// Publish an independent physical snapshot with both recovery options intact.
    ///
    /// # Errors
    /// Refuses existing files, unsafe destinations or an unverified snapshot.
    pub fn encrypted_copy(&mut self, path: &Path) -> Result<Value> {
        let keys = self.keys()?.clone();
        sealed_save(self.connection(false)?, &keys, path)?;
        let (revision, time): (i64, i64) = self
            .db
            .query_row(
                "SELECT head_revision,cast(unixepoch('subsec')*1000 AS INTEGER) FROM repository",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .db()?;
        Ok(
            json!({"location":path.file_name().unwrap_or_default().to_string_lossy(),"revision":revision,"time":time}),
        )
    }

    /// Replace the file under both leases only if its prior ciphertext is still current.
    pub(crate) fn rotate(&mut self, keys: Keys) -> Result<()> {
        self.replace_and_confirm(keys, LockedFile::confirm)
    }

    /// The rename commits the image. From that instant this owner must retain the new
    /// lease, keys and ciphertext even if directory sync or final validation fails.
    fn replace_and_confirm(
        &mut self,
        keys: Keys,
        confirm: impl FnOnce(&LockedFile) -> Result<()>,
    ) -> Result<()> {
        if !self.writable() || !self.protected() {
            return Err("protected_operation");
        }
        let bytes = image::checked(&keys, &self.bytes()?)?;
        let file = stage(self.path(), &bytes)?;
        if self.sealed.as_ref().ok_or("protected_operation")?.bytes != image::read(self.path())? {
            return Err("identity_changed");
        }
        self.file = self.file.replace(file)?;
        self.keys = Some(keys);
        let state = self.sealed.insert(Committed {
            bytes,
            failed: true,
        });
        if confirm(&self.file).is_err() {
            self.writable = false;
            return Err("protection_unconfirmed");
        }
        state.failed = false;
        Ok(())
    }

    /// Restore the previous main database without losing connection-local device identity.
    fn revert(&mut self) -> Result<()> {
        let last = self.sealed.as_ref().ok_or("protected_operation")?;
        let bytes = Zeroizing::new(self.keys()?.decrypt(&last.bytes)?);
        let db = private_copy(&bytes)?;
        let restore = Backup::new(&db, &mut self.db).db()?;
        restore
            .run_to_completion(128, std::time::Duration::from_millis(1), None)
            .db()
    }

    /// Publish an acknowledged edit only after the encrypted image has passed verification.
    ///
    /// # Errors
    /// A failure before replacement restores the previous state. If confirmation fails
    /// after replacement, the new generation remains leased and requires a fresh unlock.
    pub fn persist(&mut self) -> Result<()> {
        self.persist_with(LockedFile::confirm)
    }

    /// An in-memory rollback is safe only while the prior generation is still current.
    fn persist_with(&mut self, confirm: impl FnOnce(&LockedFile) -> Result<()>) -> Result<()> {
        if !self.protected() {
            return Ok(());
        }
        let result = self.replace_and_confirm(self.keys()?.clone(), confirm);
        if result.is_err()
            && self.sealed.as_ref().is_some_and(|state| !state.failed)
            && self.revert().is_err()
            && let Some(state) = self.sealed.as_mut()
        {
            state.failed = true;
        }
        result
    }
}

/// Inspect a detached local image for checked recovery without ever staging readable bytes.
pub(crate) fn private_copy(raw: &[u8]) -> Result<rusqlite::Connection> {
    image::memory(Some(raw)).map(|(db, _)| db)
}

/// Publish a recovered database as ciphertext in a fresh destination.
pub(crate) fn sealed_save(db: &mut rusqlite::Connection, keys: &Keys, path: &Path) -> Result<()> {
    let bytes = image::checked(keys, &image::serialize(db)?)?;
    LockedFile::publish(path, stage(path, &bytes)?)?;
    Ok(())
}

#[cfg(test)]
mod tests;
