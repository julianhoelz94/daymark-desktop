//! External navigation accepts a conservative subset of explicit web links.
//! Never canonicalize the original spelling, resolve a hostname or fetch content.
use crate::Result;

/// Plain ASCII labels prevent confusable separators, userinfo and encoded authority changes.
fn label(value: &str) -> bool {
    (1..=63).contains(&value.len())
        && !value.starts_with('-')
        && !value.ends_with('-')
        && !value.starts_with("xn--")
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

/// A fully qualified DNS name with a conventional alphabetic last label and optional port.
fn authority(raw: &str) -> bool {
    let host = if let Some((host, port)) = raw.split_once(':') {
        if !port.bytes().all(|c| c.is_ascii_digit()) || port.parse::<u16>().unwrap_or_default() == 0
        {
            return false;
        }
        host
    } else {
        raw
    };
    let Some((_, suffix)) = host.rsplit_once('.') else {
        return false;
    };
    host.len() <= 253
        && suffix.len() >= 2
        && suffix.bytes().all(|c| c.is_ascii_alphabetic())
        && host.split('.').all(label)
}

/// Reject common credentials and encoded or nested parameter names before storage.
fn public_parameter(pair: &str) -> bool {
    let Some((key, _)) = pair.split_once('=') else {
        return true;
    };
    let key = key.replace(['-', '_'], "");
    !key.contains('%')
        && ![
            "token",
            "key",
            "auth",
            "signature",
            "sig",
            "password",
            "passwd",
            "pwd",
            "secret",
            "credential",
            "session",
            "code",
            "bearer",
            "jwt",
            "access",
            "apikey",
        ]
        .iter()
        .any(|marker| key.ends_with(marker))
}

/// Check the literal address both on paste and immediately before handing it to the OS.
pub(super) fn verified(bytes: &[u8]) -> Result<&str> {
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid_request")?;
    if bytes.len() > 8192
        || text.chars().any(|c| {
            c.is_whitespace()
                || c.is_control()
                || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                || matches!(c, '\\' | '"' | '<' | '>' | '`' | '@')
        })
    {
        return Err("invalid_request");
    }
    let lower = text.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .ok_or("invalid_request")?;
    let domain = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !authority(domain) || !rest.split(['?', '#', '&', ';', '/']).all(public_parameter) {
        return Err("invalid_request");
    }
    Ok(text)
}

#[test]
fn rejects_ambiguous_origins_and_sensitive_query_names() {
    for raw in [
        "https://example.test:0",
        "https://example.test/\u{202e}confusable",
        "https://example.test:bad",
        "http://single",
        "https://8.8.8.8",
        "https://-example.test",
        "https://example..test",
        "http://xn--1.test",
        "http://example.test/#access_token=x",
        "http://example.test?%6bey=x",
        "https://example.test;a=b",
        "https://example.test\\evil.test",
        "javascript:alert(0)",
        "file:///synthetic/private.txt",
        "https://user:pass@example.test",
        "http://example.test\n",
        "http://e%40.test",
    ] {
        assert!(verified(raw.as_bytes()).is_err(), "{raw}");
    }
    for raw in [
        "http://example.test",
        "HTTPS://Sample.SITE:443/é?view=100%25&order=asc#row",
    ] {
        assert_eq!(verified(raw.as_bytes()), Ok(raw));
    }
}
