//! Explicit remote backup and independent WebDAV transport qualification.
mod backup;
mod commands;
mod dav;
mod drive;
mod enroll;
mod http;
mod jobs;
mod oauth;
mod schedule;
mod state;

use crate::Result;
pub(super) use dav::Dav;
use http::Net;
pub(super) use jobs::Jobs;
use sha2::{Digest, Sha256};
use state::{Provider, Target};
use std::path::Path;

/// Construct an opaque ID or complete ciphertext digest.
fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

/// Report local enrollment to health checks without a credential lookup or network access.
pub(super) fn enabled(root: &Path, repo: &str) -> Result<bool> {
    for provider in [Provider::Dav, Provider::Drive] {
        if Target::load(&provider.path(root, repo))?.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Load the current enrollment without opening the vault or using the network.
fn qualified(root: &Path, repo: &str) -> Result<Target> {
    let target = Target::load(&Provider::Dav.path(root, repo))?.ok_or("remote_missing")?;
    if !target.qualified {
        return Err("remote_weak");
    }
    Ok(target)
}

/// A reconnect may reuse the same URL and username but receives a fresh enrollment.
pub(super) fn live_binding(root: &Path, repo: &str) -> Result<String> {
    Ok(qualified(root, repo)?.binding())
}

/// Bind every live request, including conditional retries, to one qualified enrollment.
pub(super) fn live(root: &Path, repo: &str) -> Result<(Dav, String)> {
    let target = qualified(root, repo)?;
    let binding = target.binding();
    let expected = binding.clone();
    let root = root.to_owned();
    let repo = repo.to_owned();
    let mut net = Net::default();
    let send = net.send;
    net.send = std::sync::Arc::new(move |request| {
        if live_binding(&root, &repo)? != expected {
            return Err("remote_changed");
        }
        send(request)
    });
    Ok((target.dav(net)?, binding))
}

/// Local synthetic server with no network path, for sync coordinator tests.
#[cfg(test)]
pub(super) fn mock(
    send: impl Fn(ureq::http::Request<&[u8]>) -> Result<ureq::http::Response<Vec<u8>>>
    + Send
    + Sync
    + 'static,
) -> Dav {
    Dav::new(
        Net {
            send: std::sync::Arc::new(send),
            ..Default::default()
        },
        "https://example.invalid/",
        "",
        "",
    )
    .unwrap()
}

#[cfg(test)]
mod dav_tests;
#[cfg(test)]
mod drive_tests;

/// Seed an isolated, credential-free catalog for local pairing and review tests.
#[cfg(test)]
pub(super) fn mock_target(root: &Path, repo: &str, qualified: bool) {
    Target::new(
        "https://example.invalid/".into(),
        "Example".into(),
        String::new(),
        String::new(),
        qualified,
    )
    .unwrap()
    .save(&Provider::Dav.path(root, repo))
    .unwrap();
}

/// Bind privileged consent to both reviewed enrollments and their schedule settings.
/// Reading version history or advancing a scheduled clock leaves consent undisturbed.
pub(super) fn fingerprint(root: &Path, repo: &str) -> Result<String> {
    let mut settings = Vec::new();
    for provider in [Provider::Dav, Provider::Drive] {
        if let Some(target) = Target::load(&provider.path(root, repo))? {
            settings.push(serde_json::json!([
                provider.name(),
                target.key(),
                target.qualified,
                target.automatic,
                target.approval.as_ref().map(|approval| &approval.scope),
                target.policy
            ]));
        }
    }
    Ok(digest(
        &serde_json::to_vec(&settings).map_err(|_| "storage_error")?,
    ))
}

/// Enrollment generation, account and retention are consent inputs. No credential lookup occurs.
#[test]
fn exposure_rechecks_both_provider_settings() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let repo = "synthetic";
    let initial = fingerprint(root, repo).unwrap();
    mock_target(root, repo, true);
    let first = fingerprint(root, repo).unwrap();
    assert_ne!(first, initial);
    let dir = Provider::Drive.path(root, repo);
    let mut account = Target::new(
        "folder".into(),
        "Studio".into(),
        "reader".into(),
        "id".into(),
        false,
    )
    .unwrap();
    account.save(&dir).unwrap();
    let both = fingerprint(root, repo).unwrap();
    assert_ne!(both, first);
    account.next = 12;
    account.save(&dir).unwrap();
    assert_eq!(fingerprint(root, repo).unwrap(), both);
    account.policy.daily += 1;
    account.save(&dir).unwrap();
    assert_ne!(fingerprint(root, repo).unwrap(), both);
}
