//! Device-only handles for explicit connections. Never return credentials to the WebView.

use crate::Result;
/// Keep error messages stable even if a platform reports the account name.
const DENIED: &str = "credential_unavailable";

/// Names are opaque, destination-scoped identifiers. They never contain endpoint URLs.
fn validate(key: &str) -> Result<()> {
    if key.is_empty()
        || key.len() > 128
        || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(DENIED);
    }
    Ok(())
}

/// Resolve one native credential item, with no disk or environment fallback.
#[cfg(all(not(test), any(windows, target_os = "macos")))]
fn entry(key: &str) -> Result<keyring::Entry> {
    validate(key)?;
    keyring::Entry::new("Daymark.desktop", key).map_err(|_| DENIED)
}

/// Only an explicit missing item permits provisioning. A locked store or failed read must never
/// be mistaken for an unused slot.
#[cfg(all(not(test), any(windows, target_os = "macos")))]
pub(super) fn optional(key: &str) -> Result<Option<String>> {
    match entry(key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(DENIED),
    }
}

/// Read an existing credential. Callers without provisioning rights require a value.
pub(super) fn get(key: &str) -> Result<String> {
    optional(key)?.ok_or(DENIED)
}

/// Replace a secret only at the destination selected by the native service.
#[cfg(all(not(test), any(windows, target_os = "macos")))]
pub(super) fn set(key: &str, value: &str) -> Result<()> {
    entry(key)?.set_password(value).map_err(|_| DENIED)
}

/// Disconnection is idempotent even after local manual deletion.
#[cfg(all(not(test), any(windows, target_os = "macos")))]
pub(super) fn remove(key: &str) -> Result<()> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(DENIED),
    }
}

/// Unsupported platforms only run the isolated workflow process. Forget credentials on exit.
#[cfg(any(test, not(any(windows, target_os = "macos"))))]
mod ephemeral {
    use super::*;
    use std::{
        collections::HashMap,
        sync::{LazyLock, Mutex},
    };
    use zeroize::Zeroizing;
    /// No fallback file, no values in a test log.
    static MEMORY: LazyLock<Mutex<HashMap<String, Zeroizing<String>>>> =
        LazyLock::new(Mutex::default);
    /// Return a synthetic session's credential.
    pub(crate) fn optional(key: &str) -> Result<Option<String>> {
        validate(key)?;
        Ok(MEMORY
            .lock()
            .map_err(|_| DENIED)?
            .get(key)
            .map(|s| s.to_string()))
    }
    /// Simulate updating one item in this process only.
    pub(crate) fn set(key: &str, value: &str) -> Result<()> {
        validate(key)?;
        MEMORY
            .lock()
            .map_err(|_| DENIED)?
            .insert(key.into(), Zeroizing::new(value.into()));
        Ok(())
    }
    /// Forget the synthetic credential even when the network is down.
    pub(crate) fn remove(key: &str) -> Result<()> {
        validate(key)?;
        MEMORY.lock().map_err(|_| DENIED)?.remove(key);
        Ok(())
    }
}
#[cfg(any(test, not(any(windows, target_os = "macos"))))]
pub(super) use ephemeral::{optional, remove, set};

/// Real account stores never participate in automated test setup.
#[test]
fn no_paths_in_credential_keys() {
    for bad in [
        "",
        "../data",
        "https://example.invalid",
        "🐚",
        &"x".repeat(129),
    ] {
        assert_eq!(validate(bad), Err(DENIED));
    }
    assert!(validate("hosted-045ccba").is_ok());
}

/// Keep independent mock services isolated. No credentials enter fixtures or snapshots.
#[test]
#[cfg(any(test, not(any(windows, target_os = "macos"))))]
fn ephemeral_sessions() {
    let key = uuid::Uuid::new_v4().to_string();
    assert_eq!(optional(&key), Ok(None));
    assert_eq!(optional("../invalid"), Err(DENIED));
    set(&key, "synthetic").unwrap();
    assert_eq!(optional(&key), Ok(Some("synthetic".into())));
    assert!(get(&key).is_ok());
    remove(&key).unwrap();
    remove(&key).unwrap();
    assert!(get(&key).is_err());
}
