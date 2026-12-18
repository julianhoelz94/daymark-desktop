//! Synthetic Drive consent, account, resumable transfer and verified download tests.
use super::{
    drive::Drive,
    http::Reply,
    oauth::{Client, Login},
    *,
};
use crate::session::vault;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpStream,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tempfile::tempdir;
use ureq::http::{Request, Response};
use url::Url;

/// Use no real provider registration or browser.
const CLIENT: Client = Client {
    id: "example.invalid",
    secret: "synthetic",
};
/// Protocol-shaped in-memory destination, never requested over the network.
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3/files?upload_id=test";

/// Mutable simulation for temporary access loss and stale search results.
#[derive(Default)]
struct Fixture {
    /// Sequence of chunks durably accepted.
    data: Vec<u8>,
    /// Metadata retained on acknowledgement loss.
    meta: Value,
    /// Number of upload sessions created.
    starts: usize,
    /// Whether a completed object exists.
    complete: bool,
    /// Fail one protocol boundary.
    fault: &'static str,
}

impl Fixture {
    /// Only completed metadata is discoverable in the ordinary listing.
    fn listing(&self) -> Value {
        if self.fault == "ambiguous" {
            json!({"files":[{"id":"one"},{"id":"two"}]})
        } else if self.complete {
            json!({"files":[self.meta]})
        } else {
            json!({"files":[]})
        }
    }

    /// Emulate Google REST resources with no test-only path in the client.
    fn request(&mut self, req: Request<&[u8]>) -> Result<Reply> {
        let uri = req.uri();
        let reply = match (req.method().as_str(), uri.path()) {
            ("POST", "/token") => {
                let body = std::str::from_utf8(req.body()).unwrap();
                assert!(
                    body.contains("code_verifier=") || body.contains("grant_type=refresh_token")
                );
                if self.fault == "expired" {
                    return Ok(Response::builder().status(400).body(vec![]).unwrap());
                }
                json!({"access_token":"ephemeral","refresh_token":"synthetic"})
            }
            ("GET", "/drive/v3/about") => {
                json!({"user":{"permissionId":"account-1","emailAddress":"nobody@example.invalid"}})
            }
            ("GET", "/drive/v3/files") => {
                if self.fault == "quota" {
                    return Ok(Response::builder()
                        .status(403)
                        .body(b"storageQuotaExceeded".to_vec())
                        .unwrap());
                }
                self.listing()
            }
            ("POST", "/drive/v3/files") => json!({"id":"folder"}),
            ("GET", "/drive/v3/files/generateIds") => json!({"ids":["file"]}),
            ("DELETE", "/drive/v3/files/file") => {
                self.complete = false;
                json!({})
            }
            ("GET", "/drive/v3/files/file") => {
                if !self.complete {
                    return Ok(Response::builder().status(404).body(vec![]).unwrap());
                }
                if uri.query() == Some("alt=media") {
                    return Ok(Response::new(self.data.clone()));
                }
                self.meta.clone()
            }
            ("POST", "/upload/drive/v3/files") => {
                self.starts += 1;
                self.meta = serde_json::from_slice(req.body()).unwrap();
                self.meta["trashed"] = json!(false);
                let url = if self.fault == "redirect" {
                    "https://untrusted.invalid/"
                } else {
                    UPLOAD
                };
                return Ok(Response::builder()
                    .header("location", url)
                    .body(vec![])
                    .unwrap());
            }
            ("PUT", "/upload/drive/v3/files") => return self.chunk(&req),
            _ => panic!("unrecognized simulated operation"),
        };
        Ok(Response::new(reply.to_string().into_bytes()))
    }

    /// Simulate a resumed session, loss of a middle chunk or final acknowledgement.
    fn chunk(&mut self, req: &Request<&[u8]>) -> Result<Reply> {
        let range = req.headers()["content-range"].to_str().unwrap();
        let size = range.split_once('/').unwrap().1.parse::<usize>().unwrap();
        if self.fault == "gone" {
            self.fault = "";
            self.data.clear();
            return Ok(Response::builder().status(410).body(vec![]).unwrap());
        }
        if !req.body().is_empty() {
            assert!(range.starts_with(&format!("bytes {}-", self.data.len())));
            self.data.extend_from_slice(req.body());
        }
        self.complete = self.data.len() == size;
        if self.fault == "loss" || (self.fault == "final" && self.complete) {
            return Err("remote_unavailable");
        }
        if self.complete {
            return Ok(Response::new(vec![]));
        }
        Ok(Response::builder()
            .status(308)
            .header("range", format!("bytes=0-{}", self.data.len() - 1))
            .body(vec![])
            .unwrap())
    }
}

/// Each test owns a synthetic server and a cancellable no-network transport.
fn server() -> (Net, Arc<Mutex<Fixture>>) {
    let state = Arc::new(Mutex::new(Fixture::default()));
    let wire = state.clone();
    (
        Net {
            send: Arc::new(move |req| wire.lock().unwrap().request(req)),
            ..Default::default()
        },
        state,
    )
}

/// Return the synthetic OAuth callback to the advertised native loopback listener.
fn callback(url: &str, outcome: &str) {
    let url = Url::parse(url).unwrap();
    let params: std::collections::BTreeMap<_, _> = url.query_pairs().collect();
    assert_eq!(
        params["scope"],
        "https://www.googleapis.com/auth/drive.file"
    );
    assert_eq!(params["code_challenge_method"], "S256");
    assert_eq!(params["code_challenge"].len(), 43);
    assert!(!params.contains_key("code_verifier"));
    let redirect = Url::parse(&params["redirect_uri"]).unwrap();
    let mut socket = TcpStream::connect(("127.0.0.1", redirect.port().unwrap())).unwrap();
    write!(socket, "GET /?state={}&", params["state"]).unwrap();
    // Cross a listener poll while the callback is only partially written.
    thread::sleep(Duration::from_millis(125));
    write!(socket, "{outcome} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
    let mut ignored = [0; 512];
    let _ = socket.read(&mut ignored);
}

/// Browser cancellation, forged state, denial and confirmed scoped enrollment.
#[test]
fn desktop_pkce_and_account_switch() {
    let temp = tempdir().unwrap();
    let (net, state) = server();
    let mut jobs = Jobs::default();
    jobs.wire = Some(net.clone());
    let dir = temp.path().join("drive");
    jobs.authorize(dir.clone(), "closed", "Paper".into(), CLIENT)
        .unwrap();
    jobs.cancel("closed");
    while jobs.busy(&dir) {
        thread::sleep(Duration::from_millis(5))
    }
    assert_eq!(jobs.error(&dir), Some("remote_cancelled"));
    assert!(Target::load(&dir).unwrap().is_none());
    for result in ["state=other&code=123", "error=access_denied", "code=123"] {
        let browser = jobs
            .authorize(dir.clone(), "main", "Paper".into(), CLIENT)
            .unwrap();
        // A late close in another window must leave this consent request intact.
        jobs.cancel("closed");
        callback(browser["authorizationUrl"].as_str().unwrap(), result);
        while jobs.busy(&dir) {
            thread::sleep(Duration::from_millis(5))
        }
        if result != "code=123" {
            assert_eq!(jobs.error(&dir), Some("remote_denied"));
            assert!(Target::load(&dir).unwrap().is_none())
        }
    }
    let mut target = Target::load(&dir).unwrap().unwrap();
    assert_eq!(target.folder, "folder");
    assert!(!target.automatic);
    assert_eq!(target.account, "nobody@example.invalid");
    assert!(target.drive(net.clone(), CLIENT).is_ok());
    state.lock().unwrap().fault = "expired";
    assert!(matches!(
        target.drive(net.clone(), CLIENT),
        Err("remote_auth")
    ));
    state.lock().unwrap().fault = "";
    let key = target.key();
    target.principal = "account-2".into();
    vault::set(&target.key(), "synthetic").unwrap();
    assert!(matches!(
        target.drive(net.clone(), CLIENT),
        Err("drive_account")
    ));
    target.forget().unwrap();
    vault::remove(&key).unwrap();
    let (login, _) = Login::start(CLIENT).unwrap();
    net.stop.store(true, std::sync::atomic::Ordering::Release);
    assert_eq!(login.exchange(&net), Err("remote_cancelled"))
}

/// Resume on a new Drive client, preserving one remote ID on acknowledgement loss and expiry.
#[test]
fn resumable_and_expired_sessions() {
    for mode in ["resume", "gone"] {
        let (net, state) = server();
        let data = vec![42; 2 * 1024 * 1024 + 53];
        let client = || Drive::new(net.clone(), "temporary".into(), format!("upload-{mode}"));
        let first = client();
        assert_eq!(first.allocate().unwrap(), "file");
        state.lock().unwrap().fault = "redirect";
        assert_eq!(
            first.append("folder", "file", "version", &data),
            Err("remote_url")
        );
        state.lock().unwrap().fault = "loss";
        assert_eq!(
            first.append("folder", "file", "version", &data),
            Err("remote_unavailable")
        );
        state.lock().unwrap().fault = if mode == "gone" { "gone" } else { "final" };
        let retry = client().append("folder", "file", "version", &data);
        if mode == "resume" {
            assert_eq!(retry, Err("remote_unavailable"))
        } else {
            retry.unwrap()
        }
        state.lock().unwrap().fault = "";
        client().append("folder", "file", "version", &data).unwrap();
        assert_eq!(
            state.lock().unwrap().starts,
            if mode == "gone" { 3 } else { 2 }
        );
        assert_eq!(
            first.list("folder").unwrap(),
            vec![("version".to_owned(), "file".to_owned())]
        );
        assert_eq!(
            first.read("other", "file", "version"),
            Err("remote_incomplete")
        );
        first.delete("file").unwrap();
        state.lock().unwrap().fault = "quota";
        assert_eq!(first.list("folder"), Err("remote_space"));
        state.lock().unwrap().fault = "ambiguous";
        assert_eq!(first.folder("ambiguous"), Err("drive_ambiguous"));
        assert_eq!(first.list("../bad"), Err("remote_incomplete"));
    }
}

/// Exercise the same encrypted capture and restore pipeline as the application on a clean profile.
#[test]
fn drive_recovers_encrypted_bytes_without_a_provider_after_disconnect() {
    use super::{
        backup::{Capture, Store},
        state::filename,
    };
    use crate::{
        session::schedule::catalog::Source,
        storage::{Keys, Owner},
    };
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let mut owner = Owner::create(&dir.join("source.daymark")).unwrap();
    let recovery = dir.join("recovery");
    owner
        .set_keys(Keys::provision(&dir.join("normal"), &recovery, None).unwrap())
        .unwrap();
    let source = Source::read(owner.connection(false).unwrap(), 1_900_000_000_000).unwrap();
    let (net, state) = server();
    let mut target = Target::new(
        "folder".into(),
        "Studio".into(),
        "reader".into(),
        "account-1".into(),
        false,
    )
    .unwrap();
    target.install(dir, "synthetic").unwrap();
    let capture = Capture::take(&mut owner, &target, source, false).unwrap();
    capture
        .deliver(
            |binding| Ok(Store::Drive(binding.drive(net.clone(), CLIENT)?)),
            dir,
            &mut target,
        )
        .unwrap();
    let name = filename(&target.history[0]);
    let data = state.lock().unwrap().data.clone();
    let id = owner.identity().0.to_owned();
    assert!(!data.windows(id.len()).any(|part| part == id.as_bytes()));
    let keys = Keys::load(&recovery, None).unwrap();
    let store = Store::Drive(target.drive(net, CLIENT).unwrap());
    // A verified local receipt supports direct download even without a listing.
    let known = dir.join("known.daymark");
    store.download(&target, &keys, &name, &known).unwrap();
    assert_eq!(std::fs::read(known).unwrap(), data);
    target.history.clear();
    store.list(&mut target).unwrap();
    let file = dir.join("download.daymark");
    store.download(&target, &keys, &name, &file).unwrap();
    assert_eq!(
        store.download(&target, &keys, &name, &file),
        Err("unsafe_path")
    );
    target.forget().unwrap();
    assert_eq!(Owner::unlock(&file, keys).unwrap().identity().0, id);
}

/// Failed host launch revokes only its own pending callback, even after a retry.
#[test]
fn unavailable_browser_cancels_the_matching_listener() {
    let dir = tempdir().unwrap();
    let mut host = crate::session::Sessions::default();
    let reply = host
        .remote
        .authorize(dir.path().into(), "main", "Paper".into(), CLIENT)
        .unwrap();
    let url = reply["authorizationUrl"].as_str().unwrap();
    host.browser_unavailable("other", url);
    host.browser_unavailable("main", "expired");
    assert!(host.remote.busy(dir.path()));
    host.browser_unavailable("main", url);
    for _ in 0..200 {
        if !host.remote.busy(dir.path()) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(host.remote.error(dir.path()), Some("remote_cancelled"));
    assert!(Target::load(dir.path()).unwrap().is_none());
}
