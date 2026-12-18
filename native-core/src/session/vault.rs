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

/// Read an existing credential. Callers without provisioning rights require a value.
pub(super) fn get(key: &str) -> Result<String> {
    optional(key)?.ok_or(DENIED)
}

/// Share the production adapter with a credential-store double in unit tests.
#[cfg(any(test, windows, target_os = "macos"))]
mod platform {
    use super::{DENIED, Result, validate};
    use keyring::{Entry, Error};

    /// Resolve one native credential item, with no disk or environment fallback.
    fn entry(key: &str) -> Result<Entry> {
        validate(key)?;
        Entry::new("Daymark.desktop", key).map_err(|_| DENIED)
    }

    /// Only an explicit missing item permits provisioning.
    fn read(item: &Entry) -> Result<Option<String>> {
        match item.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(DENIED),
        }
    }

    /// A locked store or failed read must never be mistaken for an unused slot.
    pub(crate) fn optional(key: &str) -> Result<Option<String>> {
        read(&entry(key)?)
    }

    /// Replace a secret only at the destination selected by the native service.
    pub(crate) fn set(key: &str, value: &str) -> Result<()> {
        entry(key)?.set_password(value).map_err(|_| DENIED)
    }

    /// Disconnection is idempotent even after local manual deletion.
    fn forget(item: &Entry) -> Result<()> {
        match item.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(DENIED),
        }
    }

    /// Remove only one validated credential.
    pub(crate) fn remove(key: &str) -> Result<()> {
        forget(&entry(key)?)
    }

    /// Exercise the same public keyring API without opening or probing any system key store.
    #[test]
    fn unavailable_store_never_looks_empty() {
        keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
        let key = uuid::Uuid::new_v4().to_string();
        let item = entry(&key).unwrap();
        let fake: &keyring::mock::MockCredential = item.get_credential().downcast_ref().unwrap();
        assert_eq!(optional("../invalid"), Err(DENIED));
        assert_eq!(optional(&key), Ok(None));
        assert_eq!(set(&key, "synthetic"), Ok(()));
        // Mock credentials persist on one entry only. Reuse it for round-trip and fault checks.
        item.set_password("synthetic").unwrap();
        fake.set_error(Error::Invalid("locked".into(), "private".into()));
        assert_eq!(read(&item), Err(DENIED));
        assert_eq!(read(&item), Ok(Some("synthetic".into())));
        fake.set_error(Error::Invalid("locked".into(), "private".into()));
        assert_eq!(forget(&item), Err(DENIED));
        assert_eq!(forget(&item), Ok(()));
        assert_eq!(read(&item), Ok(None));
        assert_eq!(remove(&key), Ok(()));
    }
}
#[cfg(all(not(test), any(windows, target_os = "macos")))]
pub(super) use platform::{optional, remove, set};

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
