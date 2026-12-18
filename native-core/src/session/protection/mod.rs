//! Window-scoped trusted selections for local protection, encrypted transfer and recovery.
//! The renderer supplies only action names, revision checks and non-secret chooser hints.

mod recipients;

use super::{Choice, Sessions};
use crate::{
    DbResult, Result,
    storage::{self, Keys, Owner},
};
use age::secrecy::SecretString;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

/// Refuse unreviewed changes and ambiguous key flows.
const INVALID: &str = "invalid_request";
/// Other features may not produce implicit readable copies of protected work.
const BLOCKED: &str = "protected_operation";

/// A new file selection can start a flow only on the unbound picker.
enum Purpose {
    /// New protected local repository, selected before either key destination.
    Create(PathBuf),
    /// Existing protected repository or downloaded protected snapshot.
    Open(PathBuf),
    /// New backup keys for a readable owner.
    Prepare,
    /// Existing backup keys for a readable owner.
    Load,
    /// New normal and recovery identities for one encrypted local repository.
    Rotate,
}
/// Bind pending selections to the reviewed revision and the same open logical owner.
struct Flow {
    /// Trusted action and optional path.
    purpose: Purpose,
    /// Unbound picker flows have no prior identity.
    current: Option<(String, i64)>,
    /// Optional passphrase loaded locally from a separate file.
    password: Option<SecretString>,
    /// User-chosen normal key destination, with no writes until recovery is chosen too.
    normal: Option<PathBuf>,
}

/// Ephemeral selections and optional secret input are dropped on cancellation or window close.
#[derive(Default)]
pub(super) struct Pending(HashMap<String, Flow>);

impl Pending {
    /// Discard a pending flow on close, cancel or replacement.
    pub(super) fn clear(&mut self, label: &str) {
        self.0.remove(label);
    }
}

/// Closed requests prevent paths, keys or secret fields from arriving through IPC.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    /// Pick the new encrypted repository name.
    Create {},
    /// Select an existing protected repository or protected backup.
    Open {},
    /// Choose a private passphrase file for this operation.
    Passphrase {},
    /// Choose where to save the ordinary identity.
    Key {
        /// Optional hint to the host chooser for rotation.
        #[serde(default)]
        rotation: bool,
    },
    /// Choose a separate recovery file and finish local setup.
    Recovery {
        /// Optional hint to the host chooser for rotation.
        #[serde(default)]
        rotation: bool,
    },
    /// Submit the host-selected identity.
    Unlock {
        /// Recovery mode never requires the forgotten normal passphrase.
        #[serde(default)]
        recovery: bool,
    },
    /// Choose a new pair for the selected readable repository.
    Prepare {
        /// Last reviewed revision.
        expected_revision: i64,
    },
    /// Use a previously saved key for transfer.
    Load {
        /// Last reviewed revision.
        expected_revision: i64,
    },
    /// Rotate both local recipients.
    Rotate {
        /// Last reviewed revision.
        expected_revision: i64,
    },
    /// Make a separate protected copy without overwriting the source.
    Convert {
        /// Last reviewed revision.
        expected_revision: i64,
    },
    /// Discard all pending selections.
    Cancel {},
    /// Return protection flags only.
    Status {},
}

/// UI acknowledgements never include a path or a key.
fn ready() -> Value {
    json!({"ok":true})
}

impl Sessions {
    /// Block incompatible legacy flows before any staging or background work.
    pub(super) fn guard_protection(&self, label: &str, kind: &str) -> Result<()> {
        if matches!(
            kind,
            "preview"
                | "replace"
                | "copy"
                | "addDestination"
                | "schedule"
                | "trialPreview"
                | "trialConfirm"
                | "trialReturn"
        ) && self
            .windows
            .get(label)
            .and_then(|path| self.owners.get(path))
            .is_some_and(Owner::protected)
        {
            return Err(BLOCKED);
        }
        Ok(())
    }

    /// Reject changes made after a dialog opened, including rebinding this same window.
    fn protection_stamp(&mut self, label: &str) -> Result<Option<(String, i64)>> {
        if !self.windows.contains_key(label) {
            return Ok(None);
        }
        let owner = self.owner(label)?;
        let revision = owner
            .connection(true)?
            .query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
            .db()?;
        Ok(Some((owner.identity().0.to_owned(), revision)))
    }

    /// Require the picker or the exact writable owner reviewed by this user.
    fn begin_protection(
        &mut self,
        label: &str,
        purpose: Purpose,
        expected: Option<i64>,
    ) -> Result<Value> {
        let current = self.protection_stamp(label)?;
        if current.as_ref().map(|(_, revision)| *revision) != expected {
            return Err("stale_revision");
        }
        if current.is_some() && self.owner(label)?.protected() != matches!(purpose, Purpose::Rotate)
        {
            return Err(BLOCKED);
        }
        if matches!(purpose, Purpose::Rotate) {
            self.check_rotation(label)?;
        }
        if let Purpose::Create(path) = &purpose {
            storage::check_destination(path)?;
            if path.exists() {
                return Err("already_exists");
            }
        }
        self.protection.0.insert(
            label.into(),
            Flow {
                purpose,
                current,
                password: None,
                normal: None,
            },
        );
        Ok(ready())
    }

    /// Recheck the selection before generating or reading any credentials.
    fn continue_protection(
        &mut self,
        label: &str,
        flow: Option<Flow>,
        command: Request,
        path: &Path,
    ) -> Result<Value> {
        let mut flow = flow.ok_or(INVALID)?;
        if flow.current != self.protection_stamp(label)? {
            return Err("stale_revision");
        }
        let rotating = matches!(flow.purpose, Purpose::Rotate);
        let generating = !matches!(flow.purpose, Purpose::Open(_) | Purpose::Load);
        match command {
            Request::Passphrase {} if flow.normal.is_none() && flow.password.is_none() => {
                flow.password = Some(storage::passphrase(path)?);
            }
            Request::Key { rotation }
                if generating && rotation == rotating && flow.normal.is_none() =>
            {
                flow.normal = Some(path.to_owned());
            }
            Request::Recovery { rotation } if generating && rotation == rotating => {
                return self.save_pair(label, flow, path);
            }
            Request::Unlock { recovery }
                if !(generating || recovery && flow.password.is_some()) =>
            {
                let keys = Keys::load(path, flow.password.as_ref())?;
                return self.finish_protection(label, flow.purpose, keys);
            }
            _ => return Err(INVALID),
        }
        self.protection.0.insert(label.into(), flow);
        Ok(ready())
    }

    /// Recheck delivery and draft state immediately before creating either key file.
    fn save_pair(&mut self, label: &str, flow: Flow, other: &Path) -> Result<Value> {
        let normal = flow.normal.ok_or(INVALID)?;
        match &flow.purpose {
            Purpose::Rotate => self.check_rotation(label)?,
            Purpose::Prepare => self.check_new_pair(label)?,
            Purpose::Create(dest) if dest == other || dest == &normal => return Err("unsafe_path"),
            _ => (),
        }
        let keys = Keys::provision(&normal, other, flow.password.as_ref())?;
        self.finish_protection(label, flow.purpose, keys)
    }

    /// Bind an authenticated owner or change its local transfer credentials.
    fn finish_protection(&mut self, label: &str, purpose: Purpose, keys: Keys) -> Result<Value> {
        match purpose {
            Purpose::Create(path) => {
                return self.adopt(label, Owner::create_protected(&path, keys)?);
            }
            Purpose::Open(path) => return self.adopt(label, Owner::unlock(&path, keys)?),
            Purpose::Rotate => self.owner(label)?.rotate(keys)?,
            Purpose::Prepare | Purpose::Load => self.use_transfer_keys(label, keys)?,
        }
        self.read(label)
    }

    /// Cancel safely at any native dialog. Invalid requests also discard pending secrets.
    pub(super) fn protection(
        &mut self,
        label: &str,
        command: &Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let pending = self.protection.0.remove(label);
        let request: Request = serde_json::from_value(command.clone()).map_err(|_| INVALID)?;
        match (request, choice) {
            (Request::Status {}, Choice::None) => {
                let owner = self.owner(label)?;
                Ok(json!({"protected":owner.protected(),"hasKeys":owner.keys().is_ok()}))
            }
            (Request::Cancel {}, Choice::None) => Ok(Value::Null),
            (Request::Create {}, Choice::File(path)) => {
                self.begin_protection(label, Purpose::Create(path.into()), None)
            }
            (Request::Open {}, Choice::File(path)) => {
                self.begin_protection(label, Purpose::Open(path.into()), None)
            }
            (Request::Prepare { expected_revision }, Choice::None) => {
                self.begin_protection(label, Purpose::Prepare, Some(expected_revision))
            }
            (Request::Load { expected_revision }, Choice::None) => {
                self.begin_protection(label, Purpose::Load, Some(expected_revision))
            }
            (Request::Rotate { expected_revision }, Choice::None) => {
                self.begin_protection(label, Purpose::Rotate, Some(expected_revision))
            }
            (Request::Convert { expected_revision }, Choice::File(path)) => {
                self.begin_protection(label, Purpose::Prepare, Some(expected_revision))?;
                self.protection.clear(label);
                self.owner(label)?.encrypted_copy(path)
            }
            (request, Choice::File(path)) => {
                self.continue_protection(label, pending, request, path)
            }
            (_, Choice::None) => Ok(Value::Null),
            _ => Err(INVALID),
        }
    }
}

#[cfg(test)]
mod upgrade_tests;
