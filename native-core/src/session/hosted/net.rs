//! Bounded, cancellable HTTPS. A test binary alone accepts a disposable loopback provider.
use super::{BAD, LOGIN, OFFLINE};
use crate::Result;
use serde_json::Value;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use ureq::http::{Request, request::Builder};
use url::Url;

/// Reject credentials, fragments and query strings in deployment configuration.
pub(super) fn endpoint(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| BAD)?;
    let secure = url.scheme() == "https"
        || (cfg!(test) && url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
    if !secure
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || value.len() > 2048
    {
        return Err(BAD);
    }
    Ok(url)
}

/// Check one service origin before looking up any device credential.
pub(super) fn origin(value: &str) -> Result<String> {
    let url = endpoint(value)?;
    if url.path() != "/" {
        return Err(BAD);
    }
    Ok(url.origin().ascii_serialization())
}

/// Distinguish an expired token from refusal, rollback and inaccessible contents.
fn classify(code: u16) -> Result<()> {
    match code {
        200 => Ok(()),
        401 => Err(LOGIN),
        403 => Err("hosted_denied"),
        409 => Err("sync_identity"),
        400 | 404 | 413 | 422 => Err(BAD),
        _ => Err(OFFLINE),
    }
}

/// One agent per transfer, reusing connections while the caller remains authorized.
pub(super) struct Net {
    /// Public cancellation flag, shared with the window.
    pub stop: Arc<AtomicBool>,
    /// All API and OIDC traffic stays in native code.
    agent: ureq::Agent,
}
impl Net {
    /// Do not forward credentials through a redirect.
    pub fn new(stop: Arc<AtomicBool>) -> Self {
        #[expect(
            deprecated,
            reason = "The desktop uses ring for the GNU Windows target"
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let agent = ureq::Agent::config_builder()
            .https_only(!cfg!(test))
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false)
            .proxy(None)
            .build()
            .new_agent();
        Self { stop, agent }
    }
    /// Stop pending work after cancellation, disconnect, replacement or close.
    pub fn check(&self) -> Result<()> {
        if self.stop.load(Ordering::Acquire) {
            Err("hosted_cancelled")
        } else {
            Ok(())
        }
    }
    /// Return a bounded response. Discard provider errors, headers, paths and raw content.
    pub fn send(&self, builder: Builder, body: &[u8]) -> Result<Value> {
        self.check()?;
        let mut reply = self
            .agent
            .run(builder.body(body).map_err(|_| BAD)?)
            .map_err(|_| OFFLINE)?;
        self.check()?;
        classify(reply.status().as_u16())?;
        reply
            .body_mut()
            .with_config()
            .limit(1024 * 1024)
            .read_json()
            .map_err(|_| BAD)
    }
    /// Public OIDC metadata. No session credential is attached.
    pub fn get(&self, site: &str) -> Result<Value> {
        self.send(Request::get(site), &[])
    }
}
