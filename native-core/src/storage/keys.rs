//! Standard age X25519 envelopes. Device and recovery identities never enter SQLite or IPC.

use crate::Result;
use age::{
    secrecy::{ExposeSecret, SecretString},
    x25519,
};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

use zeroize::Zeroizing;

/// Refuse unbounded allocations from a selected artifact or an untrusted provider.
pub(super) const MAX_BYTES: usize = 256 * 1024 * 1024;
/// Allow room for the age header, stream tags and final chunk.
pub(super) const MAX_CIPHER: usize = MAX_BYTES + 1024 * 1024;
/// No secret or path appears in errors, including errors from parsers.
const BAD: &str = "protection_key";
/// File system error, without a path.
const IO: &str = "storage_error";
/// Each identity file has the other public recipient as an age-compatible comment.
const PEER: &str = "# Daymark other recipient ";

/// One unlocked X25519 identity and the independent public recipient for recovery.
#[derive(Clone)]
pub struct Keys {
    /// This identity is provided by a native chooser or generated on the local computer.
    identity: x25519::Identity,
    /// The other public key lets either identity produce independently recoverable updates.
    other: x25519::Recipient,
}

/// Read a small regular file with no unbounded growth between metadata and read.
fn read(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
    if !path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 16384)
    {
        return Err(BAD);
    }
    let mut bytes = Zeroizing::new(Vec::new());
    File::open(path)
        .map_err(|_| BAD)?
        .take(16385)
        .read_to_end(&mut bytes)
        .map_err(|_| BAD)?;
    if bytes.len() > 16384 {
        return Err(BAD);
    }
    Ok(bytes)
}

/// Require a separate UTF-8 phrase. Keep spaces and remove only a terminal line ending.
pub(crate) fn passphrase(path: &Path) -> Result<SecretString> {
    let bytes = read(path)?;
    let value = std::str::from_utf8(&bytes)
        .map_err(|_| BAD)?
        .trim_end_matches(['\r', '\n']);
    if value.trim().chars().count() < 12 || value.chars().any(char::is_control) {
        return Err(BAD);
    }
    Ok(SecretString::from(value.to_owned()))
}

/// Write only the authorized credential path. No directory may inherit a temporary key copy.
fn write_key(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| IO)?;
    file.write_all(bytes).map_err(|_| IO)?;
    file.sync_all().map_err(|_| IO)?;
    #[cfg(unix)]
    File::open(
        path.parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )
    .and_then(|folder| folder.sync_all())
    .map_err(|_| IO)?;
    Ok(())
}

impl Keys {
    /// Produce two separate secrets. Neither file contains its companion's secret.
    fn pair() -> (Self, Self) {
        let first = x25519::Identity::generate();
        let second = x25519::Identity::generate();
        let other = first.to_public();
        (
            Self {
                identity: first,
                other: second.to_public(),
            },
            Self {
                identity: second,
                other,
            },
        )
    }

    /// Keep a normal key compatible with age identity readers. Optionally wrap it with age scrypt.
    fn encode(&self, password: Option<&SecretString>) -> Result<Zeroizing<Vec<u8>>> {
        let text = Zeroizing::new(format!(
            "{PEER}{}\n{}\n",
            self.other,
            self.identity.to_string().expose_secret()
        ));
        if let Some(phrase) = password {
            let mut recipient = age::scrypt::Recipient::new(phrase.clone());
            recipient.set_work_factor(17);
            return age::encrypt(&recipient, text.as_bytes())
                .map(Zeroizing::new)
                .map_err(|_| BAD);
        }
        Ok(Zeroizing::new(text.as_bytes().to_vec()))
    }

    /// Ask for both destinations before allocating secrets. Validate both published copies
    /// through a real age round trip before any protected data is written or replaced.
    pub(crate) fn provision(
        normal: &Path,
        recovery: &Path,
        password: Option<&SecretString>,
    ) -> Result<Self> {
        if normal == recovery || normal.exists() || recovery.exists() {
            return Err("already_exists");
        }
        let (first, second) = Self::pair();
        write_key(normal, &first.encode(password)?)?;
        write_key(recovery, &second.encode(None)?)?;
        let primary = Self::load(normal, password)?;
        let spare = Self::load(recovery, None)?;
        let sample = uuid::Uuid::new_v4();
        let test = primary.encrypt(sample.as_bytes())?;
        if primary.decrypt(&test)?.as_slice() != sample.as_bytes()
            || spare.decrypt(&test)?.as_slice() != sample.as_bytes()
        {
            return Err(BAD);
        }
        Ok(primary)
    }

    /// Validate the complete identity file. Never infer a missing recovery recipient.
    pub(crate) fn load(path: &Path, password: Option<&SecretString>) -> Result<Self> {
        let raw = read(path)?;
        let decoded = if let Some(password) = password {
            let mut identity = age::scrypt::Identity::new(password.clone());
            identity.set_max_work_factor(18);
            Zeroizing::new(age::decrypt(&identity, &raw).map_err(|_| BAD)?)
        } else {
            raw
        };
        let mut lines = std::str::from_utf8(&decoded).map_err(|_| BAD)?.lines();
        let other = lines
            .next()
            .and_then(|line| line.strip_prefix(PEER))
            .ok_or(BAD)?
            .parse()
            .map_err(|_| BAD)?;
        let identity: x25519::Identity = lines.next().ok_or(BAD)?.parse().map_err(|_| BAD)?;
        if lines.next().is_some() || identity.to_public() == other {
            return Err(BAD);
        }
        Ok(Self { identity, other })
    }

    /// A device-only hash of the two public recipients, identical from either opening route.
    pub(crate) fn recipient_hash(&self, repository: &str) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        let mut pair = [
            self.identity.to_public().to_string(),
            self.other.to_string(),
        ];
        pair.sort();
        Sha256::new()
            .chain_update(repository)
            .chain_update(pair[0].as_bytes())
            .chain_update(pair[1].as_bytes())
            .finalize()
            .into()
    }

    /// Encrypt original bytes to the two independent recipients using a fresh age file key.
    ///
    /// # Errors
    /// Returns a safe error for oversized inputs, recipient or stream failures.
    pub fn encrypt(&self, data: &[u8]) -> Result<Vec<u8>> {
        if data.len() > MAX_BYTES {
            return Err("protection_size");
        }
        let mine = self.identity.to_public();
        let recipients: [&dyn age::Recipient; 2] = [&mine, &self.other];
        let cipher = age::Encryptor::with_recipients(recipients.into_iter()).map_err(|_| BAD)?;
        let mut bytes = Vec::new();
        let mut stream = cipher.wrap_output(&mut bytes).map_err(|_| BAD)?;
        stream.write_all(data).map_err(|_| BAD)?;
        stream.finish().map_err(|_| BAD)?;
        Ok(bytes)
    }

    /// Decrypt only complete age streams. No partial result is released to a caller.
    ///
    /// # Errors
    /// Returns a safe error on truncation, corruption, an unknown identity or excessive size.
    pub fn decrypt(&self, cipher: &[u8]) -> Result<Vec<u8>> {
        if cipher.len() > MAX_CIPHER {
            return Err("protection_size");
        }
        age::decrypt(&self.identity, cipher).map_err(|_| BAD)
    }
}
