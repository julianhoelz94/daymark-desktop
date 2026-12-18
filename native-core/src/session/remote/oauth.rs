//! Installed desktop OAuth with S256 PKCE, a single-use loopback callback and narrow file scope.
use super::http::{Net, json};
use crate::Result;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
    time::{Duration, Instant},
};
use ureq::http::Request;
use url::{Url, form_urlencoded::Serializer};
use uuid::Uuid;
use zeroize::Zeroizing;

/// Drive only grants access to files created by or explicitly shared with the app.
const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";

/// Desktop client registration is public. Neither value is treated as an authentication factor.
#[derive(Clone, Copy)]
pub(super) struct Client {
    /// Registered desktop application identifier.
    pub id: &'static str,
    /// Google desktop registration parameter, in addition to the one-time verifier.
    pub secret: &'static str,
}

impl Client {
    /// An unconfigured build cannot start a real authorization.
    pub fn configured() -> Result<Self> {
        let id = option_env!("DAYMARK_DRIVE_CLIENT_ID").unwrap_or_default();
        let secret = option_env!("DAYMARK_DRIVE_CLIENT_SECRET").unwrap_or_default();
        if id.is_empty() || secret.is_empty() {
            return Err("drive_configuration");
        }
        Ok(Self { id, secret })
    }

    /// The caller can only request a fixed Google operation. Never follow token endpoint redirects.
    fn token(&self, net: &Net, fields: &[(&str, &str)]) -> Result<Value> {
        let body = Zeroizing::new(
            Serializer::new(String::new())
                .append_pair("client_id", self.id)
                .append_pair("client_secret", self.secret)
                .extend_pairs(fields)
                .finish(),
        );
        let reply = net.run(
            Request::post("https://oauth2.googleapis.com/token")
                .header("content-type", "application/x-www-form-urlencoded"),
            body.as_bytes(),
        )?;
        if reply.status().as_u16() == 400 {
            return Err("remote_auth");
        }
        let value = json(reply)?;
        if value["scope"].as_str().is_some_and(|s| s != SCOPE) {
            return Err("remote_denied");
        }
        Ok(value)
    }

    /// Request a new short-lived token at the beginning of each transfer.
    pub fn refresh(&self, net: &Net, token: &str) -> Result<String> {
        let value = self.token(
            net,
            &[("grant_type", "refresh_token"), ("refresh_token", token)],
        )?;
        Ok(field(&value, "access_token")?.into())
    }
}

/// Reject incomplete grants or provider metadata.
pub(super) fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("remote_incomplete")
}

/// One in-memory OAuth transaction. Nothing is persisted until the account and folder are verified.
pub(super) struct Login {
    /// A desktop registration provided by the distribution.
    client: Client,
    /// Unpredictable channel binding.
    state: String,
    /// High-entropy single-use PKCE proof, never part of the authorization URL.
    verifier: Zeroizing<String>,
    /// Native loopback listener bound before opening the browser.
    socket: TcpListener,
    /// Exact redirect for both the browser and the token exchange.
    redirect: String,
}

impl Login {
    /// Open an ephemeral loopback port only at the user's explicit request.
    pub fn start(client: Client) -> Result<(Self, String)> {
        let socket = TcpListener::bind("127.0.0.1:0").map_err(|_| "remote_unavailable")?;
        socket
            .set_nonblocking(true)
            .map_err(|_| "remote_unavailable")?;
        let redirect = format!(
            "http://{}/",
            socket.local_addr().map_err(|_| "remote_unavailable")?
        );
        let state = Uuid::new_v4().simple().to_string();
        let verifier = Zeroizing::new(format!(
            "{}{}",
            Uuid::new_v4().simple(),
            Uuid::new_v4().simple()
        ));
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut uri = Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
            .map_err(|_| "drive_configuration")?;
        uri.query_pairs_mut().extend_pairs([
            ("response_type", "code"),
            ("client_id", client.id),
            ("scope", SCOPE),
            ("access_type", "offline"),
            ("prompt", "consent select_account"),
            ("redirect_uri", &redirect),
            ("state", &state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ]);
        Ok((
            Self {
                client,
                state,
                verifier,
                socket,
                redirect,
            },
            uri.into(),
        ))
    }

    /// Validate the state and reject duplicate code/state parameters.
    fn callback(&self, line: &str) -> Result<String> {
        let error = "remote_denied";
        let target = line
            .strip_prefix("GET /?")
            .and_then(|s| s.split_once(' '))
            .ok_or(error)?
            .0;
        let mut code = None;
        let mut matched = false;
        for (key, value) in url::form_urlencoded::parse(target.as_bytes()) {
            match key.as_ref() {
                "state" if !matched && value == self.state => matched = true,
                "code" if code.is_none() && !value.is_empty() => code = Some(value.into_owned()),
                "state" | "code" | "error" => return Err(error),
                _ => (),
            }
        }
        code.filter(|_| matched).ok_or(error)
    }

    /// Stop when cancelled, denied or abandoned. No retry can launch another login.
    fn wait(&self, net: &Net) -> Result<String> {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(180) {
            net.check()?;
            if let Ok((mut stream, _)) = self.socket.accept() {
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .map_err(|_| "remote_denied")?;
                let mut line = String::new();
                BufReader::new((&stream).take(8192))
                    .read_line(&mut line)
                    .map_err(|_| "remote_denied")?;
                let result = self.callback(&line);
                let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nReturn to Daymark to check the connection.");
                return result;
            }
            thread::sleep(Duration::from_millis(100));
        }
        Err("remote_cancelled")
    }

    /// Obtain both secrets once. Only the refresh token belongs in device storage.
    pub fn exchange(self, net: &Net) -> Result<(String, String)> {
        let code = self.wait(net)?;
        let value = self.client.token(
            net,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("code_verifier", &self.verifier),
                ("redirect_uri", &self.redirect),
            ],
        )?;
        Ok((
            field(&value, "access_token")?.into(),
            field(&value, "refresh_token")?.into(),
        ))
    }
}
