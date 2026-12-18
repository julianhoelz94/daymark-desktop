//! Exercise the real session router and encrypted journal against a synthetic conditional server.
use super::*;
use crate::storage::Keys;
use std::{
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tempfile::{TempDir, tempdir};
use ureq::http::Response;

/// The only network in this test is a locked byte vector.
#[derive(Default)]
struct Store {
    /// Last confirmed encrypted object.
    data: Option<Vec<u8>>,
    /// Monotonic strong validator for this test server.
    generation: u64,
    /// Number of conditional writes to decline before accepting one.
    races: u8,
    /// A competing writer can also remove the original live file.
    remove_on_race: bool,
}

/// Recheck conditional headers on every attempt, including a retry after a stale update.
fn wire(store: &Arc<Mutex<Store>>) -> remote::Dav {
    let source = Arc::clone(store);
    remote::mock(move |request| {
        let mut service = source.lock().unwrap();
        let response = Response::builder();
        let tag = format!("\"v{}\"", service.generation);
        if request.method() == "GET" {
            return Ok(match &service.data {
                Some(bytes) => response.header("etag", tag).body(bytes.clone()),
                None => response.status(404).body(vec![]),
            }
            .unwrap());
        }
        assert_eq!(request.method(), "PUT");
        if service.data.is_some() {
            assert_eq!(request.headers()["if-match"], tag);
        } else {
            assert_eq!(request.headers()["if-none-match"], "*");
        }
        if service.races > 0 {
            service.races -= 1;
            if service.remove_on_race {
                service.data = None;
            }
            return Err("remote_race");
        }
        service.data = Some(request.body().to_vec());
        service.generation += 1;
        Ok(response.status(201).body(Vec::new()).unwrap())
    })
}

/// Use a fresh registered window. No path is accepted from a renderer.
fn setup() -> (TempDir, Sessions, String) {
    let temp = tempdir().unwrap();
    let dir = temp.path();
    let mut host = Sessions::default();
    host.set_backup_folder(dir.into());
    let saved = host
        .dispatch(
            "main",
            json!({"kind":"create"}),
            Choice::File(&dir.join("sample.daymark")),
        )
        .unwrap();
    let keys = Keys::provision(&dir.join("normal"), &dir.join("recovery"), None).unwrap();
    host.owner("main").unwrap().set_keys(keys).unwrap();
    (temp, host, saved["repositoryId"].as_str().unwrap().into())
}

/// Exercise complete command validation.
fn call(host: &mut Sessions, cmd: Value) -> Result<Value> {
    host.dispatch(
        "main",
        json!({"kind":"connect","command":cmd}),
        Choice::None,
    )
}

/// Simulate a quick edit while delivery of an earlier revision is still being verified.
fn edit(host: &mut Sessions, revision: u32) {
    let command = json!({"kind":"topic","version":1,"expectedRevision":revision,"title":format!("Synthetic topic {revision}"),"mutationId":Uuid::new_v4().to_string()});
    host.dispatch(
        "main",
        json!({"kind":"execute","command":command}),
        Choice::None,
    )
    .unwrap();
}

/// Review the exact journal and opt in locally.
fn pair(host: &mut Sessions) {
    let check = call(host, json!({"kind":"review"})).unwrap();
    assert!(check["size"].as_u64().unwrap() > 0);
    call(host, json!({"kind":"pair","review":check["review"]})).unwrap();
}

/// Prevent a fixture from ever attempting a real connection.
fn start(host: &mut Sessions, store: &Arc<Mutex<Store>>) {
    host.sync.1 = Some(wire(store));
    assert_eq!(call(host, json!({"kind":"sync"})).unwrap()["done"], false);
}

/// Use only the active job identifier.
fn poll(host: &mut Sessions) -> Result<Value> {
    let id = host
        .sync
        .0
        .values()
        .next()
        .map(|job| job.id.clone())
        .unwrap_or_default();
    call(host, json!({"kind":"poll","job":id}))
}

/// Allow the worker thread to finish with a bounded wait.
fn finish(host: &mut Sessions) -> Result<()> {
    for _ in 0..2000 {
        if poll(host)?["done"] == true {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(2));
    }
    panic!("worker did not finish")
}

/// Review and exposure must reflect the selected connection and the current file.
#[test]
fn rejects_stale_consent_and_an_unsafe_service() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    assert_eq!(
        call(&mut host, json!({"kind":"review"})),
        Err("remote_missing")
    );
    remote::mock_target(root, &repo, false);
    assert_eq!(
        call(&mut host, json!({"kind":"review"})),
        Err("remote_weak")
    );
    remote::mock_target(root, &repo, true);
    let stale = call(&mut host, json!({"kind":"review"})).unwrap();
    edit(&mut host, 0);
    assert_eq!(
        call(&mut host, json!({"kind":"pair","review":stale["review"]})),
        Err("target_changed")
    );
    pair(&mut host);
    let exposure = host.exposure("main").unwrap();
    assert!(exposure.1 && exposure.2);
    assert_eq!(poll(&mut host), Err("sync_inactive"));
    assert_eq!(
        call(&mut host, json!({"kind":"sync","path":"/"})),
        Err("invalid_request")
    );
    let store = Arc::default();
    start(&mut host, &store);
    assert_eq!(host.exposure("main"), Err("repository_busy"));
    assert_eq!(
        host.advance_job("other", &repo, root, "unknown"),
        Err("repository_busy")
    );
    assert_eq!(
        call(&mut host, json!({"kind":"sync"})),
        Err("repository_busy")
    );
    call(&mut host, json!({"kind":"disconnect"})).unwrap();
    assert_eq!(finish(&mut host), Err("sync_inactive"));
    assert!(!host.exposure("main").unwrap().1);
    assert_eq!(
        guard_switch(host.owner("main").unwrap(), root, "hosted", "test"),
        Err("sync_pending")
    );
}

/// Protect local edits during a race and refuse rollback or loss of the live object.
#[test]
fn consent_and_exact_acknowledgement() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    remote::mock_target(root, &repo, true);
    edit(&mut host, 0);
    pair(&mut host);
    let store = Arc::new(Mutex::new(Store {
        races: 1,
        ..Default::default()
    }));
    start(&mut host, &store);
    for _ in 0..2000 {
        if store.lock().unwrap().generation == 1 {
            break;
        }
        assert_eq!(poll(&mut host).unwrap()["done"], false);
        thread::sleep(Duration::from_millis(2));
    }
    let old = store.lock().unwrap().data.clone().unwrap();
    assert!(!String::from_utf8_lossy(&old).contains("Synthetic topic"));
    edit(&mut host, 1);
    finish(&mut host).unwrap();
    assert_eq!(host.exposure("main").unwrap().0, 1);
    start(&mut host, &store);
    finish(&mut host).unwrap();
    assert_eq!(host.exposure("main").unwrap().0, 0);
    start(&mut host, &store);
    finish(&mut host).unwrap();
    assert_eq!(store.lock().unwrap().generation, 2);
    store.lock().unwrap().data = Some(old);
    start(&mut host, &store);
    assert_eq!(finish(&mut host), Err("sync_missing_base"));
    store.lock().unwrap().data = None;
    start(&mut host, &store);
    assert_eq!(finish(&mut host), Err("sync_missing_base"));
    assert_eq!(store.lock().unwrap().generation, 2);
    call(&mut host, json!({"kind":"disconnect"})).unwrap();
    guard_switch(host.owner("main").unwrap(), root, "hosted", "test").unwrap();
    assert_eq!(
        std::fs::read_dir(root.join("before-switch"))
            .unwrap()
            .count(),
        1
    );
}

/// Bounded retries leave the only known good copy intact.
#[test]
fn retries_stop_and_protected_switch_is_sealed() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    remote::mock_target(root, &repo, true);
    pair(&mut host);
    let store = Arc::new(Mutex::new(Store {
        races: 5,
        ..Default::default()
    }));
    start(&mut host, &store);
    assert_eq!(finish(&mut host), Err("remote_race"));
    assert_eq!(store.lock().unwrap().races, 2);
    store.lock().unwrap().data = Some(vec![0; 64]);
    start(&mut host, &store);
    assert!(finish(&mut host).is_err());
    let keys = Keys::provision(&root.join("primary2"), &root.join("recovery2"), None).unwrap();
    let mut sealed = Owner::create_protected(&root.join("sealed.daymark"), keys).unwrap();
    reconcile::pair(&mut sealed, root, METHOD, "here").unwrap();
    reconcile::disconnect(&mut sealed, root, METHOD).unwrap();
    guard_switch(&mut sealed, root, "hosted", "elsewhere").unwrap();
    let entry = std::fs::read_dir(root.join("before-switch"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap();
    assert_eq!(entry.path().extension().unwrap(), "daymark");
    assert!(!std::fs::read(entry.path()).unwrap().starts_with(b"SQLite"));
}

/// Reusing a URL and account cannot revive a prior approval or a delayed response.
#[test]
fn replacing_enrollment_invalidates_jobs_and_reviews() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    remote::mock_target(root, &repo, true);
    let stale = call(&mut host, json!({"kind":"review"})).unwrap();
    remote::mock_target(root, &repo, true);
    assert_eq!(
        call(&mut host, json!({"kind":"pair","review":stale["review"]})),
        Err("target_changed")
    );
    pair(&mut host);
    let store = Arc::default();
    start(&mut host, &store);
    remote::mock_target(root, &repo, true);
    assert_eq!(finish(&mut host), Err("remote_changed"));
    assert_eq!(store.lock().unwrap().generation, 0);
    remote::mock_target(root, &repo, false);
    assert_eq!(call(&mut host, json!({"kind":"sync"})), Err("remote_weak"));
    let state = reconcile::status(host.owner("main").unwrap(), root).unwrap();
    assert_eq!(state["error"], "remote_weak");
    assert_eq!(state["confirmed"], Value::Null);
}

/// A preview stops the initiating poll loop. It must not strand the job across all windows.
#[test]
fn preview_releases_job_and_stale_poll_cannot_steal_another() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    remote::mock_target(root, &repo, true);
    pair(&mut host);
    let path = root.join("review.daymark-backup");
    host.dispatch("main", json!({"kind":"backup"}), Choice::File(&path))
        .unwrap();
    let store = Arc::default();
    start(&mut host, &store);
    let stale = host.sync.0[&repo].id.clone();
    host.dispatch("main", json!({"kind":"preview"}), Choice::File(&path))
        .unwrap();
    assert!(!host.sync.0.contains_key(&repo));
    host.dispatch("main", json!({"kind":"cancelPreview"}), Choice::None)
        .unwrap();
    start(&mut host, &store);
    assert_eq!(
        call(&mut host, json!({"kind":"poll","job":stale})),
        Err("repository_busy")
    );
    finish(&mut host).unwrap();
    assert_eq!(store.lock().unwrap().generation, 1);
}

/// A manifest supplied by a full-file provider must also contain all rows and attachment bodies.
#[test]
fn an_incomplete_manifest_is_not_a_confirmation() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    remote::mock_target(root, &repo, true);
    edit(&mut host, 0);
    pair(&mut host);
    let original = reconcile::outbound(host.owner("main").unwrap()).unwrap();
    for missing in ["change", "blob"] {
        let mut packet: Value = serde_json::from_slice(&original).unwrap();
        if missing == "change" {
            packet["changes"] = json!([]);
        } else {
            packet["changes"][0]["rows"] =
                json!([{"table":"resource","before":null,"after":{"hash":"absent"}}]);
        }
        let cipher = host
            .owner("main")
            .unwrap()
            .keys()
            .unwrap()
            .encrypt(&serde_json::to_vec(&packet).unwrap())
            .unwrap();
        let store = Arc::new(Mutex::new(Store {
            data: Some(cipher),
            ..Default::default()
        }));
        start(&mut host, &store);
        assert_eq!(finish(&mut host), Err("sync_missing_base"));
        assert_eq!(store.lock().unwrap().generation, 0);
        let state = reconcile::status(host.owner("main").unwrap(), root).unwrap();
        assert_eq!(state["confirmed"], Value::Null);
        assert_eq!(state["upload"], 1);
    }
}

/// A verified first read pins its history even if another device then removes the object.
#[test]
fn missing_object_after_first_verified_read_pauses_the_retry() {
    let (temp, mut host, repo) = setup();
    let root = temp.path();
    remote::mock_target(root, &repo, true);
    edit(&mut host, 0);
    pair(&mut host);
    let owner = host.owner("main").unwrap();
    let packet = reconcile::outbound(owner).unwrap();
    let cipher = owner.keys().unwrap().encrypt(&packet).unwrap();
    edit(&mut host, 1);
    let store = Arc::new(Mutex::new(Store {
        data: Some(cipher),
        races: 1,
        remove_on_race: true,
        ..Default::default()
    }));
    start(&mut host, &store);
    assert_eq!(finish(&mut host), Err("sync_missing_base"));
    assert_eq!(store.lock().unwrap().generation, 0);
    let state = reconcile::status(host.owner("main").unwrap(), root).unwrap();
    assert!(state["confirmed"].is_number());
    assert_eq!(state["upload"], 1);
    assert_eq!(state["error"], "sync_missing_base");
}

/// Apply a planner edit through the same revision and mutation checks as the desktop.
fn commit(host: &mut Sessions, mut command: Value) -> Value {
    command["version"] = json!(1);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    command["expectedRevision"] = host.read("main").unwrap()["revision"].clone();
    host.command("main", command).unwrap()
}

/// Open a closed copy with its own installation identity and connection catalog.
fn profile(root: &Path, keys: &Keys) -> Sessions {
    let mut host = Sessions::default();
    host.set_backup_folder(root.into());
    host.set_draft_folder(root.join("tabs"));
    host.dispatch(
        "main",
        json!({"kind":"open"}),
        Choice::File(&root.join("sample.daymark")),
    )
    .unwrap();
    host.owner("main").unwrap().set_keys(keys.clone()).unwrap();
    host
}

/// Exercise the conditional encrypted object in both upload orders, including a stale write.
/// Check the saved records after reopening each file independently of its transport status.
#[test]
fn offline_plan_and_deadline_converge_in_either_upload_order() {
    for move_first in [true, false] {
        let (left, mut seed, repo) = setup();
        let right = tempdir().unwrap();
        edit(&mut seed, 0);
        let topic = seed.read("main").unwrap()["topicIds"][0].clone();
        let saved = commit(
            &mut seed,
            json!({"kind":"task","topicId":topic,
            "action":{"title":"Bind the folio","planned":["2028-01-31"],"due":"2028-02-02"}}),
        );
        let task = &saved["tasks"][0]["id"];
        let occurrence = &saved["occurrences"][0]["id"];
        let keys = seed.owner("main").unwrap().keys().unwrap().clone();
        drop(seed);
        std::fs::copy(
            left.path().join("sample.daymark"),
            right.path().join("sample.daymark"),
        )
        .unwrap();
        let mut mover = profile(left.path(), &keys);
        let mut editor = profile(right.path(), &keys);
        assert_ne!(mover.device, editor.device);
        let store = Arc::default();
        for (host, root) in [(&mut mover, left.path()), (&mut editor, right.path())] {
            remote::mock_target(root, &repo, true);
            pair(host);
            start(host, &store);
            finish(host).unwrap();
        }
        assert_eq!(store.lock().unwrap().generation, 1);

        commit(
            &mut mover,
            json!({"kind":"move","occurrenceId":occurrence,"taskId":task,
            "from":"2028-01-31","to":"2028-02-10"}),
        );
        commit(
            &mut editor,
            json!({"kind":"week","edit":{"field":"deadline",
            "occurrenceId":occurrence,"taskId":task,"value":"2028-02-12"}}),
        );
        let (first, second) = if move_first {
            (&mut mover, &mut editor)
        } else {
            (&mut editor, &mut mover)
        };
        start(first, &store);
        finish(first).unwrap();
        store.lock().unwrap().races = 1;
        start(second, &store);
        finish(second).unwrap();
        start(first, &store);
        finish(first).unwrap();
        assert_eq!(store.lock().unwrap().generation, 3);
        drop((mover, editor));

        for root in [left.path(), right.path()] {
            let mut reopened = profile(root, &keys);
            let records = reopened.read("main").unwrap();
            assert_eq!(records["revision"], 4);
            assert_eq!(records["tasks"], saved["tasks"]);
            assert_eq!(records["occurrences"].as_array().unwrap().len(), 1);
            let actual = &records["occurrences"][0];
            assert_eq!(&actual["id"], occurrence);
            assert_eq!(actual["planned"], json!(["2028-02-10"]));
            assert_eq!(actual["due"], "2028-02-12");
            let status = reconcile::status(reopened.owner("main").unwrap(), root).unwrap();
            assert_eq!(status["conflicts"], json!([]));
            assert_eq!(status["upload"], 0);

            remote::mock_target(root, &repo, false);
            reopened.sync.1 = Some(wire(&store));
            edit(&mut reopened, 4);
            assert_eq!(
                call(&mut reopened, json!({"kind":"sync"})),
                Err("remote_weak")
            );
            assert_eq!(reopened.exposure("main").unwrap().0, 1);
            assert_eq!(store.lock().unwrap().generation, 3);
        }
    }
}
