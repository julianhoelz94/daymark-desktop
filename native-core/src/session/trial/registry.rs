//! Device-only return paths, kept out of the portable trial and every backup.

use crate::{Result, storage::Owner};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use uuid::Uuid;

/// Return authorization binds both histories to the original local selection.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    /// Canonical path recorded from the host session.
    pub source: PathBuf,
    /// Expected original logical collection and history.
    original: (String, String),
    /// Expected trial logical collection and history.
    trial: (String, String),
}

/// Preserve the two independent logical keys of one checked owner.
fn identity(owner: &Owner) -> (String, String) {
    let (repository, history) = owner.identity();
    (repository.to_owned(), history.to_owned())
}

impl Entry {
    /// Register the verified identities before the trial receives its final name.
    pub fn write(path: &Path, original: &Owner, trial: (&str, &str)) -> Result<()> {
        let entry = Self {
            source: original.path().to_owned(),
            original: identity(original),
            trial: (trial.0.to_owned(), trial.1.to_owned()),
        };
        let error = "recovery_io";
        let mut file =
            NamedTempFile::new_in(path.parent().ok_or("unsafe_path")?).map_err(|_| error)?;
        serde_json::to_writer(&mut file, &entry).map_err(|_| error)?;
        file.as_file().sync_all().map_err(|_| error)?;
        file.persist_noclobber(path).map_err(|_| error)?;
        Ok(())
    }

    /// A portable identifier can never supply an arbitrary file path.
    pub fn load(folder: &Path, batch: &str, owner: &Owner) -> Result<Self> {
        let id = Uuid::parse_str(batch).map_err(|_| "corrupt")?;
        let file = File::open(folder.join(format!("{id}.json"))).map_err(|_| "missing_file")?;
        let entry: Self = serde_json::from_reader(file).map_err(|_| "corrupt")?;
        if entry.trial != identity(owner) || entry.source == owner.path() {
            return Err("different_repository");
        }
        Ok(entry)
    }

    /// A replaced original must not silently become the rollback destination.
    pub fn check(&self, owner: &Owner) -> Result<()> {
        if self.original != identity(owner) || owner.path() != self.source {
            return Err("identity_changed");
        }
        Ok(())
    }
}
