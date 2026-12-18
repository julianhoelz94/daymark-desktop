//! Keep an active connection on its reviewed recipients without storing any private key.
use super::{Keys, Sessions};
use crate::Result;
use std::{fs, io::Write, path::PathBuf};
use tempfile::NamedTempFile;

/// Recover locally by disconnecting a stale configuration before replacing its keys.
const CHANGED: &str = "protection_connected";
/// A private profile write failure never authorizes switching keys.
const IO: &str = "storage_error";

impl Sessions {
    /// Check the live backup and sync catalogs again when a native chooser returns.
    fn connected(&mut self, label: &str) -> Result<bool> {
        if self.schedule_root.is_none() {
            return Ok(false);
        }
        let (_, syncing, backups, _) = self.exposure(label)?;
        Ok(syncing || backups)
    }

    /// Active targets may have queued data and cursors encrypted under this generation.
    pub(super) fn check_rotation(&mut self, label: &str) -> Result<()> {
        self.no_drafts(label)?;
        if self.connected(label)? {
            return Err(CHANGED);
        }
        Ok(())
    }

    /// Device-only metadata follows remote enrollment scope, never a renderer-supplied path.
    fn recipient_file(&mut self, label: &str) -> Result<Option<PathBuf>> {
        let id = self.owner(label)?.identity().0.to_owned();
        Ok(self
            .schedule_root
            .as_ref()
            .map(|root| root.join("recipients").join(id)))
    }

    /// A destination can be configured before this device's first choice of keys.
    pub(super) fn check_new_pair(&mut self, label: &str) -> Result<()> {
        if self.connected(label)? {
            let file = self.recipient_file(label)?.ok_or(IO)?;
            if self.owner(label)?.keys().is_ok() || file.try_exists().map_err(|_| IO)? {
                return Err(CHANGED);
            }
        }
        Ok(())
    }

    /// A readable file can use either member of a saved pair after closing and reopening.
    /// A disconnected destination no longer pins the pair. Old backups retain their old keys.
    pub(super) fn use_transfer_keys(&mut self, label: &str, keys: Keys) -> Result<()> {
        if let Some(file) = self.recipient_file(label)? {
            let connected = self.connected(label)?;
            let owner = self.owner(label)?;
            let repo = owner.identity().0;
            let hash = keys.recipient_hash(repo);
            if connected
                && owner
                    .keys()
                    .is_ok_and(|current| current.recipient_hash(repo) != hash)
            {
                return Err(CHANGED);
            }
            if connected && file.try_exists().map_err(|_| IO)? {
                let info = file.symlink_metadata().map_err(|_| IO)?;
                if !info.is_file() || info.len() != 32 || fs::read(file).map_err(|_| IO)? != hash {
                    return Err(CHANGED);
                }
            } else {
                let dir = file.parent().ok_or(IO)?;
                fs::create_dir_all(dir).map_err(|_| IO)?;
                let mut stage = NamedTempFile::new_in(dir).map_err(|_| IO)?;
                stage.write_all(&hash).map_err(|_| IO)?;
                stage.as_file().sync_all().map_err(|_| IO)?;
                stage.persist(file).map_err(|_| IO)?;
            }
        }
        self.owner(label)?.set_keys(keys)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{Choice, reconcile};
    use serde_json::json;
    use tempfile::tempdir;

    /// A disconnected setting must not permanently prevent recovery or a new enrollment.
    #[test]
    fn a_live_destination_can_only_reuse_its_original_recipient_pair() {
        let temp = tempdir().unwrap();
        let dir = temp.path();
        let source = dir.join("readable.daymark");
        let spare = dir.join("spare");
        let original = Keys::provision(&dir.join("first"), &spare, None).unwrap();
        let changed = Keys::provision(&dir.join("next"), &dir.join("second"), None).unwrap();
        let mut host = Sessions::default();
        host.set_backup_folder(dir.into());
        host.dispatch("main", json!({"kind":"create"}), Choice::File(&source))
            .unwrap();
        host.check_new_pair("main").unwrap();
        host.use_transfer_keys("main", original).unwrap();
        reconcile::pair(host.owner("main").unwrap(), dir, "hosted", "synthetic").unwrap();
        assert_eq!(host.check_rotation("main"), Err(CHANGED));
        assert_eq!(host.check_new_pair("main"), Err(CHANGED));
        assert_eq!(
            host.use_transfer_keys("main", changed.clone()),
            Err(CHANGED)
        );
        host.close("main");
        host.dispatch("main", json!({"kind":"open"}), Choice::File(&source))
            .unwrap();
        assert_eq!(
            host.use_transfer_keys("main", changed.clone()),
            Err(CHANGED)
        );
        host.use_transfer_keys("main", Keys::load(&spare, None).unwrap())
            .unwrap();
        reconcile::disconnect(host.owner("main").unwrap(), dir, "hosted").unwrap();
        host.check_rotation("main").unwrap();
        host.check_new_pair("main").unwrap();
        host.use_transfer_keys("main", changed).unwrap();
    }
}
