//! Validate complete command envelopes, native choices and reviewed revisions.
use super::{
    Jobs,
    backup::Store,
    oauth::Client,
    state::{Provider, Target, filename},
};
use crate::{
    Result,
    session::{
        Choice, Sessions, reconcile,
        schedule::catalog::{Policy, Source},
    },
    storage::Owner,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

/// No credentials, native paths, provider IDs or arbitrary object URLs accepted.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    /// Local inspection only.
    Status {},
    /// Explicit disposable probe and permission to read one approved collection.
    Webdav {
        /// User-approved HTTPS collection.
        endpoint: String,
        /// Optional account. Secret arrives through a native choice.
        username: String,
        /// Affirmative consent for this enrollment.
        consent: bool,
    },
    /// Consent for the drive.file browser flow.
    Authorize {
        /// User-selected application folder.
        folder: String,
        /// Affirmative consent for this enrollment.
        consent: bool,
    },
    /// Retry an existing pending version or take a manual copy.
    Backup {
        /// Selected adapter.
        provider: Provider,
    },
    /// Configure frequency and retention per enrolled destination.
    Configure {
        /// Selected adapter.
        provider: Provider,
        /// Interval and three retention tiers.
        policy: Policy,
        /// Explicit unattended delivery consent.
        automatic: bool,
    },
    /// Protect or release a specific version from rotation.
    Pin {
        /// Selected adapter.
        provider: Provider,
        /// Exact, previously listed immutable backup name.
        version: String,
        /// Keep until explicitly released.
        pinned: bool,
    },
    /// Discover candidates within the approved collection.
    List {
        /// Selected adapter.
        provider: Provider,
    },
    /// Save a verified, independently encrypted copy without replacement.
    Download {
        /// Selected adapter.
        provider: Provider,
        /// Exact, previously listed immutable backup name.
        version: String,
    },
    /// Stop a pending connection or transfer.
    Cancel {
        /// Selected adapter.
        provider: Provider,
    },
    /// Forget a destination locally.
    Disconnect {
        /// Selected adapter.
        provider: Provider,
    },
}

/// Native UTC time only. The renderer cannot forge an expiry or a snapshot timestamp.
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Local inspection reveals neither raw errors nor unreviewed content.
fn report(jobs: &mut Jobs, owner: &mut Owner, root: &Path) -> Result<Value> {
    let bytes = owner.snapshot_size()?;
    let mut result = json!({"destinations":[],"busy":[],"errors":{},"bytes":bytes,
        "keys":owner.keys().is_ok(),"driveAvailable":Client::configured().is_ok()});
    for provider in [Provider::Dav, Provider::Drive] {
        let dir = provider.path(root, owner.identity().0);
        let active = jobs.busy(&dir);
        if active {
            result["busy"]
                .as_array_mut()
                .ok_or("storage_error")?
                .push(json!(provider.name()));
        }
        if let Some(error) = jobs.error(&dir) {
            result["errors"][provider.name()] = json!(error)
        }
        if let Some(target) = Target::load(&dir)? {
            let mut entry = target.report(provider, owner);
            entry["downloaded"] =
                json!(jobs.downloads.contains(&dir) && jobs.error(&dir).is_none() && !active);
            result["destinations"]
                .as_array_mut()
                .ok_or("storage_error")?
                .push(entry);
        }
    }
    Ok(result)
}

impl Sessions {
    /// Bind one transfer to a single writable session. Reject stale actions before any I/O.
    pub(in crate::session) fn remote(
        &mut self,
        label: &str,
        command: &Value,
        choice: Choice<'_>,
    ) -> Result<Value> {
        let root = self.schedule_root.clone().ok_or("schedule_unavailable")?;
        let path = self.windows.get(label).ok_or("no_repository")?;
        let owner = self.owners.get_mut(path).ok_or("no_repository")?;
        if !owner.writable() || owner.schema_version() != crate::storage::LATEST as u32 {
            return Err("read_only");
        }
        let (request, binding) = reviewed(owner, command)?;
        let jobs = &mut self.remote;
        match request {
            Request::Status {} => report(jobs, owner, &root),
            Request::Webdav {
                endpoint,
                username,
                consent,
            } if consent => {
                let dir = Provider::Dav.path(&root, owner.identity().0);
                jobs.webdav(dir, label, &endpoint, username, choice)
            }
            Request::Authorize { folder, consent } if consent => {
                let dir = Provider::Drive.path(&root, owner.identity().0);
                jobs.authorize(dir, label, folder, Client::configured()?)
            }
            Request::Cancel { provider } => {
                jobs.stop(&provider.path(&root, owner.identity().0));
                Ok(Value::Null)
            }
            Request::Download { .. } if matches!(choice, Choice::None) => Ok(Value::Null),
            other => jobs.action(owner, &root, label, other, choice, binding),
        }
    }
}

impl Jobs {
    /// Each operation owns the corresponding local queue until it finishes.
    fn action(
        &mut self,
        owner: &mut Owner,
        root: &Path,
        label: &str,
        request: Request,
        choice: Choice<'_>,
        binding: Option<String>,
    ) -> Result<Value> {
        let provider = match &request {
            Request::Backup { provider }
            | Request::List { provider }
            | Request::Download { provider, .. }
            | Request::Configure { provider, .. }
            | Request::Pin { provider, .. }
            | Request::Disconnect { provider } => *provider,
            _ => return Err("invalid_request"),
        };
        let dir = provider.path(root, owner.identity().0);
        if self.busy(&dir) {
            return Err("remote_busy");
        }
        let mut target = Target::load(&dir)?.ok_or("remote_missing")?;
        if binding != Some(target.binding()) {
            return Err("remote_changed");
        }
        self.stop(&dir);
        match (request, choice) {
            (Request::Disconnect { .. }, _) => {
                if provider == Provider::Dav
                    && reconcile::status(owner, root)?["provider"] == "webdav"
                {
                    return Err("remote_paired");
                }
                target.forget()?;
                fs::remove_file(dir.join("catalog.json")).map_err(|_| "storage_error")?;
                let _ = fs::remove_file(dir.join("pending"));
            }
            (Request::Backup { .. }, _) => {
                self.capture(owner, provider, dir, target, label, now())?
            }
            (Request::List { .. }, _) => self.start(dir, label, move |net, folder| {
                Store::open(provider, &target, net)?.list(&mut target)?;
                target.save(folder)
            })?,
            (Request::Download { version, .. }, Choice::File(path)) => {
                let keys = owner.keys()?.clone();
                let file = path.to_owned();
                self.start(dir.clone(), label, move |net, _| {
                    Store::open(provider, &target, net)?.download(&target, &keys, &version, &file)
                })?;
                self.downloads.insert(dir);
            }
            (other, _) => preferences(other, &dir, &mut target, owner)?,
        }
        Ok(Value::Null)
    }
}

/// A retention change takes effect only at the next successful upload.
fn preferences(request: Request, dir: &Path, target: &mut Target, owner: &mut Owner) -> Result<()> {
    match request {
        Request::Configure {
            policy, automatic, ..
        } => {
            let time = now();
            target.next = policy.next(time)?;
            target.configure_schedule(owner, automatic, time)?;
            target.policy = policy;
        }
        Request::Pin {
            version, pinned, ..
        } => {
            target
                .history
                .iter_mut()
                .find(|item| filename(item) == version)
                .ok_or("invalid_request")?
                .pinned = pinned;
        }
        _ => return Err("invalid_request"),
    }
    target.save(dir)
}

/// Separate approval for committed content and the enrollment the user actually saw.
fn reviewed(owner: &mut Owner, command: &Value) -> Result<(Request, Option<String>)> {
    let mut input = command.clone();
    let data = input.as_object_mut().ok_or("invalid_request")?;
    if data.get("kind").is_none_or(|v| v != "status") {
        let revision = data
            .remove("revision")
            .and_then(|v| v.as_i64())
            .ok_or("invalid_request")?;
        if Source::read(owner.connection(false)?, now())?.revision != revision {
            return Err("stale_revision");
        }
    }
    let binding =
        if data.contains_key("provider") && data.get("kind").is_some_and(|kind| kind != "cancel") {
            data.remove("binding")
                .and_then(|value| value.as_str().map(str::to_owned))
        } else {
            None
        };
    let request: Request = serde_json::from_value(input).map_err(|_| "invalid_request")?;
    Ok((request, binding))
}
