//! Loopback transport for native-only unit runs. The separate PG rehearsal uses the same clients.
use super::*;
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
};

/// Minimal fake service for tests without a PostgreSQL toolchain.
#[derive(Default)]
struct State {
    /// Deployment generation.
    epoch: String,
    /// Per-device approval decisions.
    devices: BTreeMap<String, String>,
    /// Addressed ciphertext only.
    chunks: BTreeMap<String, Value>,
    /// Published notification order.
    entries: Vec<Value>,
}

/// Read a single bounded HTTP request on a disposable test connection.
fn request(stream: &TcpStream) -> (String, Vec<u8>) {
    let mut reader = BufReader::new(stream);
    let mut lines = vec![];
    let mut length = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
            break;
        }
        if let Some(size) = line.to_lowercase().strip_prefix("content-length: ") {
            length = size.trim().parse::<usize>().unwrap();
        }
        lines.push(line);
    }
    assert!(length <= 1024 * 1024);
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    (lines.concat(), body)
}

impl State {
    /// Emulate only the service's public HTTP response shape.
    fn operation(&mut self, input: Value) -> Value {
        let id = input["device"].as_str().unwrap();
        let kind = input["kind"].as_str().unwrap();
        let mut out = json!({"epoch":self.epoch,"head":self.entries.len()});
        match kind {
            "pair" => {
                let mode = if self.devices.is_empty() {
                    "active"
                } else {
                    "pending"
                };
                out["state"] = json!(
                    self.devices
                        .entry(id.to_owned())
                        .or_insert_with(|| mode.into())
                );
            }
            "approve" | "revoke" | "devices" => {
                if let Some(target) = input["target"].as_str() {
                    self.devices.insert(
                        target.to_owned(),
                        if kind == "approve" {
                            "active".into()
                        } else {
                            "revoked".into()
                        },
                    );
                }
                out["devices"]=json!(self.devices.iter().map(|(key,state)|json!({"device":key,"seen":"2026-01-01T12:00:00Z","state":state})).collect::<Vec<_>>());
            }
            "put" => {
                let key = input["hash"].as_str().unwrap();
                self.chunks.insert(key.to_owned(), input["bytes"].clone());
                out["hash"] = json!(key);
            }
            "get" => out["bytes"] = self.chunks[input["hash"].as_str().unwrap()].clone(),
            "pull" => {
                out["next"] = json!(self.entries.get(input["cursor"].as_u64().unwrap() as usize))
            }
            "publish" => self.entries.push(
                json!({"cursor":self.entries.len()+1,"ids":input["ids"],"chunks":input["chunks"]}),
            ),
            _ => panic!("unexpected protocol method"),
        }
        out
    }

    /// Check the PKCE challenge without issuing any real credentials.
    fn respond(&mut self, site: &str, mut stream: TcpStream) {
        let (header, bytes) = request(&stream);
        let mut code = 200;
        let body=if header.starts_with("GET /v1/config "){
            json!({"issuer":site,"client":"client","audience":"relay"})
        }else if header.starts_with("GET /.well-known/"){
            json!({"issuer":site,"authorization_endpoint":format!("{site}/authorize"),"token_endpoint":format!("{site}/token")})
        }else if header.starts_with("POST /token "){
            let form=url::form_urlencoded::parse(&bytes).collect::<BTreeMap<_,_>>();
            assert_eq!(form["code"],URL_SAFE_NO_PAD.encode(Sha256::digest(form["code_verifier"].as_bytes())));
            json!({"access_token":"synthetic"})
        }else{
            let input:Value=serde_json::from_slice(&bytes).unwrap();
            if self.devices.get(input["device"].as_str().unwrap()).is_some_and(|s|s=="revoked"){
                code=403;
                json!({})
            }else{self.operation(input)}
        }.to_string();
        write!(stream,"HTTP/1.1 {code} Test\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
    }
}

/// A test endpoint is permitted exclusively on a random local port.
pub(super) struct LocalServer {
    /// Address seen by both profiles.
    pub site: String,
    /// Stop the mock when the test ends.
    stop: Option<std::sync::mpsc::Sender<()>>,
    /// Inject an HTTP outage or deployment rollback without interrupting the local databases.
    pub fail: std::sync::Arc<std::sync::atomic::AtomicU16>,
}
impl LocalServer {
    /// Use a disposable external fixture if explicitly selected, otherwise run a local stub.
    pub fn start() -> Self {
        if let Ok(site) = std::env::var("DAYMARK_PRIVATE_FIXTURE") {
            assert!(site.starts_with("http://127.0.0.1:"));
            return Self {
                site,
                stop: None,
                fail: Default::default(),
            };
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let site = address.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let fail = std::sync::Arc::new(std::sync::atomic::AtomicU16::new(0));
        let error = fail.clone();
        std::thread::spawn(move || {
            let mut state = State {
                epoch: Uuid::new_v4().to_string(),
                ..State::default()
            };
            for stream in listener.incoming() {
                if rx.try_recv().is_ok() {
                    return;
                }
                let mut stream = stream.unwrap();
                let code = error.load(std::sync::atomic::Ordering::Acquire);
                if code > 0 {
                    request(&stream);
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {code} Test\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{{}}"
                    );
                } else {
                    state.respond(&address, stream);
                }
            }
        });
        Self {
            site,
            stop: Some(tx),
            fail,
        }
    }
}
impl Drop for LocalServer {
    fn drop(&mut self) {
        if let Some(tx) = &self.stop {
            let _ = tx.send(());
            let _ = TcpStream::connect(&self.site[7..]);
        }
    }
}
