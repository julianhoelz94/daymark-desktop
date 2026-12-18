//! Optional hosted synchronization. Workers never hold a SQLite connection or OS credential handle.
mod channel;
mod delivery;
mod jobs;
mod net;
mod oauth;
mod profile;
#[cfg(test)]
mod tests;

use super::{Choice, Sessions, connect, reconcile};
use crate::{
    Result,
    storage::{Owner, valid_id},
};
pub(super) use jobs::Hosted;
use jobs::Work;
use profile::{Book, Scope};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, path::Path};
use uuid::Uuid;

/// Redacted failures shared by the API, identity provider and transfer checks.
const BAD: &str = "hosted_invalid";
/// Expired or missing access token.
const LOGIN: &str = "hosted_login";
/// A retry is safe while the acknowledged queue and cursor stay unchanged.
const OFFLINE: &str = "hosted_offline";
/// Durable transport identifier.
const PROVIDER: &str = "hosted";

/// Lowercase SHA-256 for file scoping or exact byte checks.
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Two independently random UUIDs supply a PKCE verifier or installation credential.
fn secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

/// Only public device identities and an explicit HTTPS origin may enter through the renderer.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    /// Local inspection only.
    Status {},
    /// Start explicit public-client authentication.
    SignIn {
        /// Reviewed HTTPS service.
        origin: String,
        /// Separate opt-in.
        consent: bool,
        /// Last visible revision.
        expected_revision: i64,
    },
    /// Compare the visible pairing identities again before issuing a registration.
    Pair {
        /// Logical repository.
        repository: String,
        /// Installation.
        device: String,
        /// Last visible revision.
        expected_revision: i64,
    },
    /// Fetch current addresses and account status.
    Devices {},
    /// Grant another installation access.
    Approve {
        /// Device ID approved by the owner.
        target: String,
    },
    /// Stop delivery to another installation.
    Revoke {
        /// Device ID whose access ends immediately.
        target: String,
    },
    /// Poll the service and exchange complete actions.
    Sync {},
    /// Advance an existing worker without blocking the owner.
    Poll {
        /// Opaque worker identity allocated by the native host.
        job: String,
    },
    /// Cancel outstanding operations.
    Cancel {
        /// A detached control may stop only its own transfer.
        job: String,
    },
    /// Sign out locally, retaining offline work and the checked cursor.
    Disconnect {},
}

/// One request borrows the owner on the local thread only.
pub(super) struct Local<'a> {
    /// Scope from the trusted window binding.
    scope: Scope,
    /// Currently locked portable repository.
    owner: &'a mut Owner,
    /// Native device catalog root.
    root: &'a Path,
    /// Native window label.
    label: &'a str,
}

impl Local<'_> {
    /// Validate the local revision for all identity decisions.
    fn checked(&mut self, expected: i64) -> Result<()> {
        if reconcile::status(self.owner, self.root)?["revision"] != expected {
            return Err("stale_revision");
        }
        Ok(())
    }
    /// Report only nonsecret values. This operation never contacts the network.
    fn describe(&mut self) -> Result<Value> {
        let active = reconcile::status(self.owner, self.root)?["provider"] == PROVIDER;
        let origin = self.scope.account().ok().map(|account| account.site);
        Ok(
            json!({"repository":self.scope.repository,"history":self.scope.history,
            "device":self.scope.device,"origin":origin,"active":active,"ready":self.owner.keys().is_ok()}),
        )
    }
    /// Keep a suspended service paired to its exact origin until explicitly signed out.
    fn login(&mut self, origin: String, consent: bool, revision: i64) -> Result<Work> {
        self.checked(revision)?;
        self.owner.keys()?;
        let site = net::origin(&origin)?;
        if !consent {
            return Err("invalid_request");
        }
        if self.describe()?["active"] == true {
            reconcile::active(self.owner, self.root, PROVIDER, &site)?;
        }
        Ok(Work::Login(site))
    }
    /// Only an opted-in provider may request network reads or writes after pairing.
    fn prepare(&mut self, request: Request) -> Result<Work> {
        if let Request::SignIn {
            origin,
            consent,
            expected_revision,
        } = request
        {
            return self.login(origin, consent, expected_revision);
        }
        let account = self.scope.account()?;
        let site = &account.site;
        if let Request::Pair {
            repository,
            device,
            expected_revision,
        } = request
        {
            self.checked(expected_revision)?;
            if repository != self.scope.repository || device != self.scope.device {
                return Err("sync_identity");
            }
            connect::guard_switch(self.owner, self.root, PROVIDER, site)?;
        } else {
            let known = reconcile::active(self.owner, self.root, PROVIDER, site)?;
            return self.authorized(request, known);
        }
        Ok(Work::Pair)
    }
    /// Limit commands to checked IDs. Never accept a raw relay message from the webview.
    fn authorized(&mut self, request: Request, known: BTreeSet<String>) -> Result<Work> {
        let body = match request {
            Request::Devices {} => json!({"kind":"devices"}),
            Request::Approve { target } if valid_id(&target) => {
                json!({"kind":"approve","target":target})
            }
            Request::Revoke { target } if valid_id(&target) => {
                json!({"kind":"revoke","target":target})
            }
            Request::Sync {} => {
                let report = reconcile::status(self.owner, self.root)?;
                let idle = report["upload"] == 0
                    && report["confirmed"].is_number()
                    && report["error"].is_null();
                let data = if idle {
                    None
                } else {
                    Some(reconcile::outbound(self.owner)?)
                };
                return Ok(Work::Sync(data, known));
            }
            _ => return Err("invalid_request"),
        };
        Ok(Work::Devices(body))
    }
    /// Disconnect locally even when the provider is inaccessible.
    fn disconnect(&mut self) -> Result<Value> {
        if self.describe()?["active"] == true {
            reconcile::disconnect(self.owner, self.root, PROVIDER)?;
        }
        self.scope.forget()?;
        Ok(json!({"active":false}))
    }
}

impl Sessions {
    /// Route to a writable owner without accepting a path, device secret or arbitrary account.
    pub(super) fn hosted(
        &mut self,
        label: &str,
        command: &Value,
        _choice: Choice<'_>,
    ) -> Result<Value> {
        let request = serde_json::from_value(command.clone()).map_err(|_| "invalid_request")?;
        let path = self.windows.get(label).ok_or("no_repository")?;
        let owner = self.owners.get_mut(path).ok_or("no_repository")?;
        owner.connection(true)?;
        let device = self.device.clone().ok_or("read_only")?;
        let root = self.schedule_root.as_deref().ok_or("sync_unavailable")?;
        let scope = Scope::new(owner, device, root);
        self.hosted.handle(
            Local {
                scope,
                label,
                owner,
                root,
            },
            request,
        )
    }
}
