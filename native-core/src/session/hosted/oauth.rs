//! Native public-client authorization. Only the authorization URL goes to the system browser.
use super::{
    BAD, LOGIN, OFFLINE,
    net::{self, Net},
};
use crate::Result;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    time::{Duration, Instant},
};
use ureq::http::Request;
use url::{Url, form_urlencoded};
use uuid::Uuid;
use zeroize::Zeroizing;

/// Public deployment policy, never a secret.
#[derive(Deserialize)]
struct Identity {
    /// Provider URL from an explicitly trusted service.
    issuer: String,
    /// Registered native client identifier.
    client: String,
    /// Pinned resource server.
    audience: String,
}

/// Authorization and token endpoints come from the same HTTPS provider origin.
fn endpoints(net: &Net, identity: &Identity) -> Result<(Url, Url)> {
    let issuer = net::endpoint(&identity.issuer)?;
    let metadata = net.get(&format!(
        "{}/.well-known/openid-configuration",
        identity.issuer.trim_end_matches('/')
    ))?;
    let authorization = net::endpoint(metadata["authorization_endpoint"].as_str().ok_or(LOGIN)?)?;
    let token = net::endpoint(metadata["token_endpoint"].as_str().ok_or(LOGIN)?)?;
    if metadata["issuer"] != identity.issuer
        || issuer.origin() != authorization.origin()
        || issuer.origin() != token.origin()
    {
        return Err(LOGIN);
    }
    Ok((authorization, token))
}

/// Require exactly one matching state and one nonempty code at our private callback path.
fn callback(request: &str, state: &str) -> Result<String> {
    let target = request
        .strip_prefix("GET ")
        .and_then(|s| s.split_once(' '))
        .ok_or(LOGIN)?
        .0;
    if !target.starts_with("/callback?") {
        return Err(LOGIN);
    }
    let url = Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_| LOGIN)?;
    let mut code = None;
    let mut seen = false;
    for (name, value) in url.query_pairs() {
        match name.as_ref() {
            "state" if !seen && value == state => seen = true,
            "code" if code.is_none() && !value.is_empty() => code = Some(value.into_owned()),
            "code" | "state" | "error" => return Err(LOGIN),
            _ => {}
        }
    }
    code.filter(|_| seen).ok_or(LOGIN)
}

/// Read the first request line only, allowing packet fragmentation.
fn consume(stream: &mut TcpStream, state: &str) -> Result<String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|_| LOGIN)?;
    let mut bytes = [0u8; 8192];
    let mut used = 0;
    loop {
        let count = stream.read(&mut bytes[used..]).map_err(|_| LOGIN)?;
        if count == 0 {
            return Err(LOGIN);
        }
        used += count;
        if bytes[..used].contains(&b'\n') {
            break;
        }
    }
    callback(
        std::str::from_utf8(&bytes[..used]).map_err(|_| LOGIN)?,
        state,
    )
}

/// Wait only on a worker thread. Ignore stray local requests until the state matches.
fn wait(net: &Net, listener: TcpListener, state: &str) -> Result<String> {
    listener.set_nonblocking(true).map_err(|_| OFFLINE)?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(180) {
        net.check()?;
        if let Ok((mut stream, _)) = listener.accept() {
            let code = consume(&mut stream, state);
            let _=stream.write_all(b"HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nReturn to Daymark.");
            if code.is_ok() {
                return code;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(LOGIN)
}

/// Sign in with an ephemeral loopback port and S256 PKCE. The access token stays native.
pub(super) fn login(
    net: &Net,
    origin: &str,
    launch: impl FnOnce(String) -> Result<()>,
) -> Result<Zeroizing<String>> {
    let identity: Identity =
        serde_json::from_value(net.get(&format!("{origin}/v1/config"))?).map_err(|_| BAD)?;
    let (mut auth, token) = endpoints(net, &identity)?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| OFFLINE)?;
    let redirect = format!(
        "http://{}/callback",
        listener.local_addr().map_err(|_| OFFLINE)?
    );
    let state = Uuid::new_v4().to_string();
    let verifier = super::secret();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    auth.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", &identity.client),
        ("redirect_uri", &redirect),
        ("scope", "openid daymark.sync"),
        ("audience", &identity.audience),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    launch(auth.into())?;
    let code = wait(net, listener, &state)?;
    let body = form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("client_id", &identity.client),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
        ])
        .finish();
    let mut response = net.send(
        Request::post(token.as_str()).header("Content-Type", "application/x-www-form-urlencoded"),
        body.as_bytes(),
    )?;
    let Some(serde_json::Value::String(raw)) = response
        .get_mut("access_token")
        .map(serde_json::Value::take)
    else {
        return Err(LOGIN);
    };
    let access = Zeroizing::new(raw);
    if access.is_empty() || access.len() > 8192 || !access.bytes().all(|c| c.is_ascii_graphic()) {
        return Err(LOGIN);
    }
    Ok(access)
}

#[test]
fn callback_binds_state_and_rejects_repeated_fields() {
    for line in [
        "POST /callback?code=x&state=y HTTP/1.1",
        "GET /?code=x&state=y HTTP/1.1",
        "GET /callback?state=x&code=y HTTP/1.1",
        "GET /callback?state=y&code=z&code=x HTTP/1.1",
        "GET /callback?state=y&state=y&code=z HTTP/1.1",
        "GET /callback?code=z HTTP/1.1",
    ] {
        assert!(callback(line, "y").is_err());
    }
    assert_eq!(
        callback("GET /callback?iss=test&code=a%20b&state=y HTTP/1.1", "y").unwrap(),
        "a b"
    );
}
