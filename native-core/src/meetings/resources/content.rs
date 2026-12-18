//! Portable data has a closed representation. Reject invalid batches before writing any rows.
use super::{INVALID, fields, url};
use crate::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Aggregate decoded ceiling, enforced before decoding each successive item.
pub(super) const MAX: usize = 8 << 20;

/// A human name may contain spaces and Unicode. It may never carry a drive or folder.
fn filename(value: &Value) -> Result<()> {
    let name = value.as_str().ok_or(INVALID)?;
    if name.trim().is_empty()
        || matches!(name, "." | "..")
        || name.chars().count() > 255
        || name.contains(['/', ':', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err(INVALID);
    }
    Ok(())
}

/// Require a bare media type. Parameters can carry environment-specific details.
fn media(value: &str) -> bool {
    let Some((main, sub)) = value.split_once('/') else {
        return false;
    };
    value.len() <= 128
        && [main, sub].iter().all(|v| {
            !v.is_empty()
                && v.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-.+_".contains(&c))
        })
}

/// Identify common encoded image containers without decoding or displaying untrusted files.
fn image(bytes: &[u8], mime: &str) -> bool {
    match mime {
        "image/png" => bytes.len() >= 57 && bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}

/// Preserve line endings, tabs and leading whitespace exactly as received.
fn textual(kind: &str, mime: &str, bytes: &[u8]) -> Result<()> {
    if bytes.len() > 1 << 20 || bytes.contains(&0) || std::str::from_utf8(bytes).is_err() {
        return Err(INVALID);
    }
    match (kind, mime) {
        ("bookmark", "text/uri-list") => url::verified(bytes).map(|_| ()),
        ("snippet" | "code", "text/plain") | ("table", "text/tab-separated-values") => Ok(()),
        _ => Err(INVALID),
    }
}

/// Parse and validate a single clipboard representation, returning the original binary bytes.
pub(super) fn decode(item: &Value, remaining: usize) -> Result<Vec<u8>> {
    fields(item, &["kind", "mime", "filename", "title", "payload"])?;
    let encoded = item["payload"].as_str().ok_or(INVALID)?;
    if encoded.is_empty() || encoded.len() > remaining.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| INVALID)?;
    if bytes.len() > remaining {
        return Err(INVALID);
    }
    validate(item, &bytes)?;
    Ok(bytes)
}

/// Reject unsafe combinations of filename, kind and media type.
fn validate(item: &Value, bytes: &[u8]) -> Result<()> {
    let kind = item["kind"].as_str().ok_or(INVALID)?;
    let mime = item["mime"].as_str().ok_or(INVALID)?;
    if matches!(kind, "file" | "image") {
        filename(&item["filename"])?;
        if !media(mime) || (kind == "image" && !image(bytes, mime)) {
            return Err(INVALID);
        }
        return Ok(());
    }
    if item.get("filename").is_some() {
        return Err(INVALID);
    }
    textual(kind, mime, bytes)
}

/// A physical blob is addressed independently of its logical references and media type.
pub(super) fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
