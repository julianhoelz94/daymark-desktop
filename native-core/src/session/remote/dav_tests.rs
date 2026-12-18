//! Fault-injection WebDAV service. Byte comparisons operate on generated test repositories only.
use super::*;
use crate::{
    session::{Choice, Sessions},
    storage::Keys,
};
use http::Reply;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tempfile::tempdir;
use ureq::http::{Request, Response};

/// In-memory service with controllable compliance and interruption modes.
#[derive(Default)]
struct Fixture {
    /// All attempted requests, including reads and authentication failures.
    requests: usize,
    /// Remote namespace.
    objects: BTreeMap<String, Vec<u8>>,
    /// Failure injected by the test.
    fault: &'static str,
}

impl Fixture {
    /// Noncompliant variants intentionally accept a stale or duplicate write.
    fn conflicts(&self, req: &Request<&[u8]>, tag: Option<&str>) -> bool {
        if req.headers().contains_key("if-none-match") {
            tag.is_some() && self.fault != "create"
        } else {
            req.headers()["if-match"] != tag.unwrap_or("") && self.fault != "stale"
        }
    }

    /// Isolate the standards matrix from the client implementation.
    fn request(&mut self, req: Request<&[u8]>) -> Result<Reply> {
        self.requests += 1;
        let name = req.uri().path().rsplit('/').next().unwrap();
        let value = self.objects.get(name);
        let tag = value.map(|v| format!("\"{}\"", digest(v)));
        let response = Response::builder();
        let reply = match req.method().as_str() {
            "PROPFIND" => {
                let xml = self
                    .objects
                    .keys()
                    .map(|name| format!("<D:href>/Work/{name}</D:href>"))
                    .collect::<String>();
                response.status(207).body(
                    format!(r#"<D:multistatus xmlns:D="DAV:">{xml}</D:multistatus>"#).into_bytes(),
                )
            }
            "GET" => match value {
                Some(bytes) => {
                    let validator = if self.fault == "weak" {
                        "W/\"weak\"".to_string()
                    } else {
                        tag.unwrap()
                    };
                    response.header("etag", validator).body(bytes.clone())
                }
                None => response.status(404).body(vec![]),
            },
            "DELETE" => {
                self.objects.remove(name);
                response.status(204).body(vec![])
            }
            "PUT" => {
                let conflict = self.conflicts(&req, tag.as_deref());
                if conflict {
                    return Err("remote_race");
                }
                if self.fault != "false" {
                    self.objects.insert(name.into(), req.body().to_vec());
                }
                if self.fault == "loss" {
                    return Err("remote_unavailable");
                }
                response.status(201).body(vec![])
            }
            _ => panic!(),
        };
        Ok(reply.unwrap())
    }
}

/// A stale or weak server must never receive a live write.
#[test]
fn conditional_matrix_and_live_cas() {
    for fault in ["weak", "create", "stale", "false", ""] {
        let service = Mutex::new(Fixture {
            fault,
            ..Default::default()
        });
        let dav = mock(move |req| service.lock().unwrap().request(req));
        assert!(!dav.destination().is_empty());
        if fault == "false" {
            assert_eq!(dav.probe(), Err("remote_incomplete"));
            continue;
        }
        assert_eq!(dav.probe(), Ok(fault.is_empty()));
        assert!(dav.read().unwrap().is_none());
        if !fault.is_empty() {
            continue;
        }
        let first = dav.write(None, b"one").unwrap();
        assert_eq!(dav.write(None, b"two"), Err("remote_race"));
        let second = dav.write(Some(&first), b"two").unwrap();
        assert_ne!(first, second);
        assert_eq!(dav.write(Some(&first), b"old"), Err("remote_race"));
        assert_eq!(dav.read().unwrap().unwrap().1, b"two");
        assert_eq!(dav.write(Some("*"), b"bad"), Err("remote_weak"));
        dav.cancellation()
            .store(true, std::sync::atomic::Ordering::Release);
        assert_eq!(dav.read(), Err("remote_cancelled"));
    }
    for url in [
        "file:///tmp",
        "https://u:p@a/",
        "https://a/?token=0",
        "https://a/daymark-live.snapshot",
    ] {
        assert_eq!(dav::folder(url), Err("remote_url"))
    }
    assert_eq!(
        dav::folder("https://example.invalid/New work/图").unwrap(),
        "https://example.invalid/New%20work/%E5%9B%BE/"
    );
}

/// Route all controls through the untrusted envelope, with a separate native choice.
fn call(host: &mut Sessions, mut command: Value, choice: Choice<'_>) -> Result<Value> {
    if command["provider"] == "dav" && command["kind"] != "cancel" && command["binding"].is_null() {
        let status = call(host, json!({"kind":"status"}), Choice::None)?;
        command["binding"] = status["destinations"][0]["binding"].clone();
    }
    host.dispatch("main", json!({"kind":"remote","command":command}), choice)
}

/// Wait only for this process's synthetic provider.
fn settled(host: &mut Sessions) -> Value {
    for _ in 0..500 {
        let state = call(host, json!({"kind":"status"}), Choice::None).unwrap();
        if state["busy"] == json!([]) {
            return state;
        }
        thread::sleep(Duration::from_millis(10))
    }
    panic!("simulated job timed out")
}

/// A readable source, unavailable keys, interrupted acknowledgement, retention, recovery and disconnect.
#[test]
fn independent_encrypted_backup_retries_exact_identity() {
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let mut host = Sessions::default();
    host.set_backup_folder(dir.into());
    let created = host
        .dispatch(
            "main",
            json!({"kind":"create"}),
            Choice::File(&dir.join("sample.daymark")),
        )
        .unwrap();
    let repo = created["repositoryId"].as_str().unwrap();
    let revision = created["revision"].as_i64().unwrap();
    assert!(!enabled(dir, repo).unwrap());
    let service = Arc::new(Mutex::new(Fixture::default()));
    let wire = service.clone();
    host.remote.wire = Some(Net {
        send: Arc::new(move |req| wire.lock().unwrap().request(req)),
        ..Default::default()
    });
    let pass = dir.join("password");
    fs::write(&pass, "app-only\n").unwrap();
    let enroll = json!({"kind":"webdav","endpoint":"https://example.invalid/Work & Play","username":"owner","consent":true,"revision":revision});
    call(&mut host, enroll.clone(), Choice::None).unwrap();
    call(&mut host, enroll.clone(), Choice::File(&pass)).unwrap();
    assert_eq!(settled(&mut host)["destinations"][0]["qualified"], true);
    assert!(enabled(dir, repo).unwrap());
    assert!(live(dir, repo).is_ok());
    let backup = json!({"kind":"backup","provider":"dav","revision":revision});
    assert_eq!(
        call(&mut host, backup.clone(), Choice::None),
        Err("protection_required")
    );
    assert!(service.lock().unwrap().objects.is_empty());
    let recovery = dir.join("recovery");
    let keys = Keys::provision(&dir.join("normal"), &recovery, None).unwrap();
    host.owner("main").unwrap().set_keys(keys).unwrap();
    service.lock().unwrap().fault = "loss";
    call(&mut host, backup.clone(), Choice::None).unwrap();
    let failed = settled(&mut host);
    assert_eq!(failed["destinations"][0]["pending"], true);
    assert_eq!(failed["destinations"][0]["history"], json!([]));
    let bytes = service
        .lock()
        .unwrap()
        .objects
        .values()
        .next()
        .unwrap()
        .clone();
    assert!(
        !bytes
            .windows(repo.len())
            .any(|part| part == repo.as_bytes())
    );
    service.lock().unwrap().fault = "";
    call(&mut host, backup, Choice::None).unwrap();
    let done = settled(&mut host);
    assert_eq!(service.lock().unwrap().objects.len(), 1);
    let name = &done["destinations"][0]["history"][0]["name"];
    assert_eq!(name, service.lock().unwrap().objects.keys().next().unwrap());
    let pin =
        json!({"kind":"pin","provider":"dav","revision":revision,"version":name,"pinned":true});
    call(&mut host, pin, Choice::None).unwrap();
    let policy = json!({"daily":0,"weekly":0,"monthly":0,"intervalHours":1});
    call(&mut host,json!({"kind":"configure","provider":"dav","revision":revision,"policy":policy,"automatic":true}),Choice::None).unwrap();
    host.tick_remote(u64::MAX);
    assert_eq!(
        settled(&mut host)["destinations"][0]["history"][0]["pinned"],
        true
    );
    let remove = json!({"kind":"disconnect","provider":"dav","revision":revision});
    call(&mut host, remove.clone(), Choice::None).unwrap();
    assert!(!enabled(dir, repo).unwrap());
    call(&mut host, enroll, Choice::File(&pass)).unwrap();
    settled(&mut host);
    let stale = json!({"kind":"backup","provider":"dav","revision":revision,"binding":done["destinations"][0]["binding"]});
    assert_eq!(call(&mut host, stale, Choice::None), Err("remote_changed"));
    call(
        &mut host,
        json!({"kind":"list","provider":"dav","revision":revision}),
        Choice::None,
    )
    .unwrap();
    assert_eq!(
        settled(&mut host)["destinations"][0]["candidates"][0],
        *name
    );
    let dest = dir.join("download.daymark");
    let down = json!({"kind":"download","provider":"dav","revision":revision,"version":name});
    call(&mut host, down.clone(), Choice::File(&dest)).unwrap();
    let restored = settled(&mut host);
    assert_eq!(restored["errors"], json!({}));
    assert_eq!(restored["destinations"][0]["downloaded"], true);
    assert_eq!(fs::read(&dest).unwrap(), bytes);
    service
        .lock()
        .unwrap()
        .objects
        .insert(name.as_str().unwrap().into(), vec![1]);
    call(&mut host, down, Choice::File(&dest)).unwrap();
    assert_eq!(settled(&mut host)["errors"]["dav"], "remote_incomplete");
    call(&mut host, remove, Choice::None).unwrap();
    let copy = crate::storage::Owner::unlock(&dest, Keys::load(&recovery, None).unwrap()).unwrap();
    assert_eq!(copy.identity().0, repo);
    host.close("main");
}

/// Only verified automatic versions on this enrollment can rotate. An outage never prunes.
#[test]
fn automatic_rotation_keeps_last_verified_while_local_backups_remain_available() {
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let mut host = Sessions::default();
    host.set_backup_folder(dir.join("settings"));
    let service = Arc::new(Mutex::new(Fixture::default()));
    let wire = service.clone();
    host.remote.wire = Some(Net {
        send: Arc::new(move |req| wire.lock().unwrap().request(req)),
        ..Default::default()
    });
    host.dispatch(
        "main",
        json!({"kind":"create"}),
        Choice::File(&dir.join("sample.daymark")),
    )
    .unwrap();
    host.owner("main")
        .unwrap()
        .set_keys(Keys::provision(&dir.join("device"), &dir.join("spare"), None).unwrap())
        .unwrap();
    let enroll = json!({"kind":"webdav","endpoint":"https://example.invalid/","username":"","consent":true,"revision":0});
    call(&mut host, enroll.clone(), Choice::None).unwrap();
    settled(&mut host);
    assert_eq!(call(&mut host, enroll, Choice::None), Err("remote_busy"));
    let policy = json!({"daily":0,"weekly":0,"monthly":0,"intervalHours":1});
    call(
        &mut host,
        json!({"kind":"configure","provider":"dav","revision":0,"policy":policy,"automatic":true}),
        Choice::None,
    )
    .unwrap();
    host.tick_remote(2_000_000_000_000);
    let first = settled(&mut host)["destinations"][0]["history"][0]["name"]
        .as_str()
        .unwrap()
        .to_string();
    service.lock().unwrap().fault = "false";
    host.dispatch("main",json!({"kind":"execute","command":{"kind":"topic","version":1,"expectedRevision":0,"title":"Synthetic","mutationId":uuid::Uuid::new_v4().to_string()}}),Choice::None).unwrap();
    host.tick_remote(2_000_100_000_000);
    host.dispatch(
        "main",
        json!({"kind":"backup"}),
        Choice::File(&dir.join("offline.daymark-backup")),
    )
    .unwrap();
    let blocked = settled(&mut host);
    assert_eq!(blocked["errors"]["dav"], "remote_incomplete");
    assert!(service.lock().unwrap().objects.contains_key(&first));
    service.lock().unwrap().fault = "";
    call(
        &mut host,
        json!({"kind":"backup","provider":"dav","revision":1}),
        Choice::None,
    )
    .unwrap();
    let state = settled(&mut host);
    assert_eq!(state["destinations"][0]["history"][0]["revision"], 1);
    assert!(!service.lock().unwrap().objects.contains_key(&first));
    host.tick_remote(2_001_000_000_000);
    assert_eq!(settled(&mut host)["busy"], json!([]));
    host.close("main");
}

/// Enrollment cancellation and weak qualification must leave the live channel unavailable.
#[test]
fn cancel_pending_probe_and_reject_weak_binding() {
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let mut host = Sessions::default();
    host.set_backup_folder(dir.into());
    let created = host
        .dispatch(
            "main",
            json!({"kind":"create"}),
            Choice::File(&dir.join("sample.daymark")),
        )
        .unwrap();
    let repo = created["repositoryId"].as_str().unwrap();
    let (release, gate) = std::sync::mpsc::channel();
    let gate = Mutex::new(gate);
    host.remote.wire = Some(Net {
        send: Arc::new(move |_| {
            gate.lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            Ok(Response::new(vec![]))
        }),
        ..Default::default()
    });
    let mut request = json!({"kind":"webdav","endpoint":"https://example.invalid/","username":"user","consent":true,"revision":0});
    assert_eq!(
        call(&mut host, request.clone(), Choice::File(dir)),
        Err("remote_auth")
    );
    let invalid = dir.join("wrong-secret");
    fs::write(&invalid, "a\nb").unwrap();
    assert_eq!(
        call(&mut host, request.clone(), Choice::File(&invalid)),
        Err("remote_auth")
    );
    request["username"] = json!("");
    call(&mut host, request, Choice::None).unwrap();
    let backup = json!({"kind":"backup","provider":"dav","revision":0});
    assert_eq!(call(&mut host, backup, Choice::None), Err("remote_busy"));
    call(
        &mut host,
        json!({"kind":"cancel","provider":"dav","revision":0}),
        Choice::None,
    )
    .unwrap();
    let _ = release.send(());
    assert_eq!(settled(&mut host)["errors"]["dav"], "remote_cancelled");
    assert!(!enabled(dir, repo).unwrap());
    mock_target(dir, repo, false);
    assert!(matches!(live(dir, repo), Err("remote_weak")));
    host.close("main");
}

/// A restored copy, changed recipients or rollback must never inherit unattended approval.
#[test]
fn automatic_delivery_requires_the_approved_copy_and_branch() {
    use crate::storage::Owner;
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let source = dir.join("work.daymark");
    let restored = dir.join("restored.daymark");
    let mut host = Sessions::default();
    host.set_backup_folder(dir.into());
    let service = Arc::new(Mutex::new(Fixture::default()));
    let wire = service.clone();
    host.remote.wire = Some(Net {
        send: Arc::new(move |req| wire.lock().unwrap().request(req)),
        ..Default::default()
    });
    let keys = Keys::provision(&dir.join("normal"), &dir.join("spare"), None).unwrap();
    let owner = Owner::create_protected(&source, keys.clone()).unwrap();
    let repo = owner.identity().0.to_owned();
    mock_target(dir, &repo, true);
    let initial = fingerprint(dir, &repo).unwrap();
    host.adopt("main", owner).unwrap();
    host.owner("main")
        .unwrap()
        .encrypted_copy(&restored)
        .unwrap();
    let mut settings = json!({"kind":"configure","provider":"dav","revision":0,"automatic":true,
        "policy":{"daily":14,"weekly":8,"monthly":12,"intervalHours":1}});
    call(&mut host, settings.clone(), Choice::None).unwrap();
    let approved = fingerprint(dir, &repo).unwrap();
    assert_ne!(initial, approved);
    host.close("main");

    let time = 2_000_000_000_000;
    host.adopt("main", Owner::unlock(&restored, keys.clone()).unwrap())
        .unwrap();
    host.tick_remote(time);
    let status = settled(&mut host);
    assert_eq!(status["destinations"][0]["automatic"], false);
    assert_eq!(
        status["destinations"][0]["failure"],
        "remote_schedule_review"
    );
    assert_eq!(service.lock().unwrap().requests, 0);
    host.close("main");

    // Replacing the recipients at the same path also invalidates the consent.
    let other = Keys::provision(&dir.join("other"), &dir.join("second"), None).unwrap();
    let mut owner = Owner::unlock(&source, keys.clone()).unwrap();
    owner.rotate(other).unwrap();
    host.adopt("main", owner).unwrap();
    host.tick_remote(time);
    assert_eq!(settled(&mut host)["destinations"][0]["automatic"], false);
    assert_eq!(service.lock().unwrap().requests, 0);
    host.owner("main").unwrap().rotate(keys.clone()).unwrap();
    host.dispatch("main",json!({"kind":"execute","command":{"kind":"topic","version":1,"expectedRevision":0,"title":"Current","mutationId":uuid::Uuid::new_v4().to_string()}}),Choice::None).unwrap();
    host.tick_remote(time);
    assert_eq!(
        settled(&mut host)["destinations"][0]["history"][0]["revision"],
        1
    );
    let count = service.lock().unwrap().requests;
    assert!(count > 0);
    assert_eq!(fingerprint(dir, &repo).unwrap(), approved);
    host.close("main");

    // Restore the older encrypted snapshot onto the original synthetic path.
    fs::copy(&restored, &source).unwrap();
    host.adopt("main", Owner::unlock(&source, keys).unwrap())
        .unwrap();
    host.tick_remote(time + 7_200_000);
    assert_eq!(settled(&mut host)["destinations"][0]["automatic"], false);
    assert_eq!(service.lock().unwrap().requests, count);
    call(&mut host, settings.clone(), Choice::None).unwrap();
    host.tick_remote(time + 7_200_000);
    assert_eq!(
        settled(&mut host)["destinations"][0]["history"][0]["revision"],
        0
    );
    assert!(service.lock().unwrap().requests > count);
    settings["automatic"] = json!(false);
    call(&mut host, settings, Choice::None).unwrap();
    assert_eq!(settled(&mut host)["destinations"][0]["automatic"], false);
    host.close("main");
}
