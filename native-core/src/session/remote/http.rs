//! Confidential, bounded HTTPS transport. No redirects, retries or raw diagnostics.
use crate::Result;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use ureq::http::{Request, Response, request::Builder};

/// In-memory reply, capped by the native transport.
pub(super) type Reply = Response<Vec<u8>>;
/// Inject a synthetic service in tests, without special endpoints in the product.
type Transport = dyn Fn(Request<&[u8]>) -> Result<Reply> + Send + Sync;

/// One cancellable job. Check revocation before every request, including chunk retries.
#[derive(Clone)]
pub(super) struct Net {
    /// Secret-free cancellation handle.
    pub stop: Arc<AtomicBool>,
    /// Unredirected native request handler.
    pub send: Arc<Transport>,
}

impl Default for Net {
    fn default() -> Self {
        #[expect(
            deprecated,
            reason = "The Windows GNU toolchain uses ring for the TLS 1.2 and 1.3 client."
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let agent = client(true);
        Self {
            stop: Arc::default(),
            send: Arc::new(move |request| transmit(&agent, request)),
        }
    }
}

/// No proxy discovery or redirects. Only the local transport test accepts plain HTTP.
fn client(secure: bool) -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .allow_non_standard_methods(true)
        .timeout_global(Some(Duration::from_secs(120)))
        .https_only(secure)
        .proxy(None)
        .max_redirects(0)
        .build()
        .new_agent()
}

/// Limit malformed metadata, quota pages and unexpectedly large snapshot responses.
fn transmit(agent: &ureq::Agent, request: Request<&[u8]>) -> Result<Reply> {
    let response = agent.run(request).map_err(|_| "remote_unavailable")?;
    let (parts, mut body) = response.into_parts();
    let data = body
        .with_config()
        .limit(768 * 1024 * 1024)
        .read_to_vec()
        .map_err(|_| "remote_incomplete")?;
    Ok(Response::from_parts(parts, data))
}

impl Net {
    /// A disconnect must not advance a job after its outstanding request returns.
    pub fn check(&self) -> Result<()> {
        if self.stop.load(Ordering::Acquire) {
            Err("remote_cancelled")
        } else {
            Ok(())
        }
    }

    /// Keep code, state, token and authorization headers out of any diagnostic.
    pub fn run(&self, builder: Builder, body: &[u8]) -> Result<Reply> {
        self.check()?;
        let reply = (self.send)(builder.body(body).map_err(|_| "invalid_request")?)?;
        self.check()?;
        match reply.status().as_u16() {
            401 => Err("remote_auth"),
            403 if !quota(reply.body()) => Err("remote_denied"),
            403 | 507 => Err("remote_space"),
            412 => Err("remote_race"),
            _ => Ok(reply),
        }
    }
}

/// Drive describes exhausted storage separately from revoked folder access.
fn quota(body: &[u8]) -> bool {
    String::from_utf8_lossy(body).contains("storageQuotaExceeded")
}

/// Fail closed on redirects and failed or unsupported requests.
pub(super) fn success(reply: Reply) -> Result<Reply> {
    if reply.status().is_success() {
        Ok(reply)
    } else {
        Err("remote_unavailable")
    }
}

/// Admission of an unexpected body cannot expose implementation errors to the UI.
pub(super) fn json(reply: Reply) -> Result<serde_json::Value> {
    serde_json::from_slice(success(reply)?.body()).map_err(|_| "remote_incomplete")
}

/// Response metadata must be present, unique and well formed.
pub(super) fn header<'a>(reply: &'a Reply, key: &str) -> Result<&'a str> {
    let mut values = reply.headers().get_all(key).iter();
    let value = values
        .next()
        .and_then(|v| v.to_str().ok())
        .ok_or("remote_incomplete")?;
    if values.next().is_some() {
        return Err("remote_incomplete");
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    //! Local disposable HTTP exchange to check the actual body reader.
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    /// Plain HTTP cannot pass the production agent. Simulated responses contain no user data.
    #[test]
    fn bounded_body_reader_and_transport_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let uri = format!("http://{}/", listener.local_addr().unwrap());
        assert_eq!(
            Net::default().run(Request::get(&uri), b"").unwrap_err(),
            "remote_unavailable"
        );
        let task = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut input = [0; 512];
            let _ = socket.read(&mut input).unwrap();
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc")
                .unwrap();
        });
        let agent = client(false);
        let reply = transmit(&agent, Request::get(uri).body(&[][..]).unwrap()).unwrap();
        assert_eq!(reply.body(), b"abc");
        task.join().unwrap();
        for (code, message) in [
            (401, "remote_auth"),
            (403, "remote_denied"),
            (507, "remote_space"),
            (412, "remote_race"),
        ] {
            let net = Net {
                send: Arc::new(move |_| Ok(Response::builder().status(code).body(vec![]).unwrap())),
                ..Default::default()
            };
            assert_eq!(
                net.run(Request::get("https://example.invalid"), b"")
                    .unwrap_err(),
                message
            );
            net.stop.store(true, Ordering::Release);
            assert!(net.check().is_err());
        }
    }
}

#[cfg(test)]
#[path = "loopback.rs"]
mod loopback;
