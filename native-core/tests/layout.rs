//! Device layout, owner isolation and authorization across synthetic restarts.
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::tempdir;
use uuid::Uuid;

/// Direct the host to a disposable device profile.
fn host(root: &Path) -> Sessions {
    let mut registry = Sessions::default();
    registry.set_draft_folder(root.join("drafts"));
    registry
}

/// Only this mock native chooser supplies a path.
fn choose(host: &mut Sessions, label: &str, request: Value, path: &Path) -> Value {
    host.dispatch(label, request, Choice::File(path)).unwrap()
}

/// Invoke an existing tab command for one bound window.
fn call(host: &mut Sessions, label: &str, edit: Value) -> Result<Value> {
    host.dispatch(label, json!({"kind":"tabs","edit":edit}), Choice::None)
}

/// Fetch the startup view or a refresh for a window without local edits.
fn check(host: &mut Sessions, label: &str) -> Value {
    call(host, label, json!({"kind":"check","revision":0})).unwrap()
}

/// Synthetic selection with a valid calendar day, split target and real tab identities.
fn layout() -> Value {
    let active = Uuid::new_v4().to_string();
    let split = Uuid::new_v4().to_string();
    let mut view = json!({
        "id":active,"topic":"*","reply":"","selected":"","view":"new-meeting",
        "calendar":{"anchor":"2032-02-29","workdays":true,"showClosed":false,"monthZoom":2,
            "card":"2032-02-29","occurrence":Uuid::new_v4().to_string(),"showHidden":true},
        "cursor":{"field":"meeting","start":2,"end":6,"direction":"forward","pageTop":123.5,
            "gridTop":98,"paneTop":241,"asideTop":60,"documentTop":19,"archived":true},
        "drafts":{"forms":{},"images":{}}
    });
    let first = view.clone();
    view["id"] = json!(split);
    view["view"] = json!("week");
    view["companion"] = json!({"kind":"resource","id":Uuid::new_v4().to_string()});
    json!({"version":1,"active":active,"pinned":[active],"split":split,"tabs":[first,view]})
}

/// Write layout separately from durable unsaved form data.
fn save(host: &mut Sessions, state: &Value) {
    let mut view = state["tabs"][0].clone();
    view["drafts"]["forms"]["meeting"] =
        json!({"base":{"meeting":""},"fields":{"meeting":"Synthetic unfinished note"}});
    call(host, "primary", json!({"kind":"save","view":view})).unwrap();
    call(host, "primary", json!({"kind":"layout","layout":state})).unwrap();
}

/// Resolve the only scoped draft directory in an isolated profile.
fn folder(root: &Path) -> PathBuf {
    fs::read_dir(root.join("drafts"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path()
}

/// Restart after a crash. Rejoin a draft once, only in its original physical repository.
#[test]
fn scoped_once_without_writing_portable_state() {
    let root = tempdir().unwrap();
    let file = root.path().join("Studio.daymark");
    let state = layout();
    let mut first = host(root.path());
    choose(&mut first, "primary", json!({"kind":"create"}), &file);
    assert_eq!(check(&mut first, "primary")["layoutEnabled"], true);
    let bytes = fs::read(&file).unwrap();
    save(&mut first, &state);
    assert_eq!(fs::read(&file).unwrap(), bytes);
    drop(first);
    let copy = root.path().join("Moved.daymark");
    fs::copy(&file, &copy).unwrap();
    let mut next = host(root.path());
    choose(&mut next, "other", json!({"kind":"open"}), &copy);
    let other = check(&mut next, "other");
    assert!(other["layout"].is_null());
    assert_eq!(other["recovered"], json!([]));
    next.close("other");
    choose(&mut next, "primary", json!({"kind":"open"}), &file);
    let initial = check(&mut next, "primary");
    assert_eq!(initial["layout"], state);
    assert_eq!(initial["recovered"][0]["id"], state["active"]);
    assert_eq!(
        initial["recovered"][0]["drafts"]["forms"]["meeting"]["fields"]["meeting"],
        "Synthetic unfinished note"
    );
    assert!(check(&mut next, "primary")["layout"].is_null());
    next.attach("primary", "second");
    let other = check(&mut next, "second");
    assert!(other["layoutEnabled"].is_null());
    assert_eq!(other["recovered"], json!([]));
    assert_eq!(
        call(&mut next, "second", json!({"kind":"layout","layout":state})),
        Err("repository_busy")
    );
}

/// A damaged layout may never invalidate a separately authenticated draft.
#[test]
fn damaged_layout_recovers_drafts_and_can_be_replaced() {
    let root = tempdir().unwrap();
    let path = root.path().join("Studio.daymark");
    let mut registry = host(root.path());
    choose(&mut registry, "primary", json!({"kind":"create"}), &path);
    check(&mut registry, "primary");
    let state = layout();
    save(&mut registry, &state);
    registry.close("primary");
    let path_layout = folder(root.path()).join("workspace.layout");
    fs::write(&path_layout, b"{").unwrap();
    choose(&mut registry, "primary", json!({"kind":"open"}), &path);
    let result = check(&mut registry, "primary");
    assert_eq!(result["layoutDamaged"], true);
    assert_eq!(result["recovered"][0]["id"], state["active"]);
    save(&mut registry, &state);
    let mut device: Value = serde_json::from_slice(&fs::read(&path_layout).unwrap()).unwrap();
    device["scope"] = json!("different");
    fs::write(&path_layout, device.to_string()).unwrap();
    registry.close("primary");
    choose(&mut registry, "primary", json!({"kind":"open"}), &path);
    assert_eq!(check(&mut registry, "primary")["layoutDamaged"], true);
}

/// Reject unsupported versions, undeclared data, missing links and titles posing as identifiers.
#[test]
fn malformed_view_cannot_replace_the_last_good_layout() {
    let root = tempdir().unwrap();
    let file = root.path().join("Studio.daymark");
    let mut registry = host(root.path());
    choose(&mut registry, "primary", json!({"kind":"create"}), &file);
    check(&mut registry, "primary");
    let state = layout();
    save(&mut registry, &state);
    for (field, invalid) in [
        ("/version", json!(2)),
        ("/active", json!("unknown")),
        ("/split", state["active"].clone()),
        ("/pinned", json!(["unknown"])),
        ("/pinned", json!([state["active"], state["active"]])),
        ("/tabs/0/id", state["split"].clone()),
        ("/tabs/0/drafts/images", json!({"image":"unrelated"})),
        ("/tabs/0/calendar/anchor", json!("2031-02-29")),
        ("/tabs/0/calendar", json!({"path":"entry"})),
        ("/tabs/0/calendar/monthZoom", json!(99)),
        ("/tabs/0/cursor/start", json!(-1)),
        ("/tabs/0/cursor/direction", json!("vertical")),
        ("/tabs/0/cursor/pageTop", json!(1e20)),
        ("/tabs/0/cursor", json!({"path":"entry"})),
        ("/tabs/1/companion/id", json!("malformed")),
        ("/tabs", json!(vec![state["tabs"][0].clone(); 65])),
    ] {
        let mut bad = state.clone();
        *bad.pointer_mut(field).unwrap() = invalid;
        assert!(
            call(
                &mut registry,
                "primary",
                json!({"kind":"layout","layout":bad})
            )
            .is_err(),
            "{field}"
        );
    }
    registry.close("primary");
    choose(&mut registry, "primary", json!({"kind":"open"}), &file);
    assert_eq!(check(&mut registry, "primary")["layout"], state);
}

/// A device may select only the documented shortcuts, shared across repositories.
#[test]
fn shortcut_is_a_device_setting() {
    let root = tempdir().unwrap();
    let mut registry = host(root.path());
    choose(
        &mut registry,
        "A",
        json!({"kind":"create"}),
        &root.path().join("A.daymark"),
    );
    assert!(
        call(&mut registry, "A", json!({"kind":"shortcut"}))
            .unwrap()
            .is_null()
    );
    assert!(
        call(
            &mut registry,
            "A",
            json!({"kind":"shortcut","value":"../evil"})
        )
        .is_err()
    );
    for name in ["space", "y", "j"] {
        call(&mut registry, "A", json!({"kind":"shortcut","value":name})).unwrap();
        assert_eq!(check(&mut registry, "A")["shortcut"], name);
    }
    drop(registry);
    let mut next = host(root.path());
    choose(
        &mut next,
        "B",
        json!({"kind":"create"}),
        &root.path().join("B.daymark"),
    );
    assert_eq!(
        call(&mut next, "B", json!({"kind":"shortcut"})).unwrap(),
        "j"
    );
    assert_eq!(check(&mut next, "B")["shortcut"], "j");
}

/// The host uses only a local unlock choice, never secret text in a request.
fn protect(host: &mut Sessions, root: &Path, op: Value, file: &str) {
    choose(
        host,
        "primary",
        json!({"kind":"protection","command":op}),
        &root.join(file),
    );
}

/// Both device files require the repository keys. Unlocking restores them together.
#[test]
fn sealed_layout_requires_unlock() {
    let root = tempdir().unwrap();
    let mut registry = host(root.path());
    protect(
        &mut registry,
        root.path(),
        json!({"kind":"create"}),
        "Private.daymark",
    );
    protect(&mut registry, root.path(), json!({"kind":"key"}), "key.txt");
    protect(
        &mut registry,
        root.path(),
        json!({"kind":"recovery"}),
        "rescue.txt",
    );
    check(&mut registry, "primary");
    let reports = json!({"kind":"reports","change":{"version":0,"items":[{"name":"Synthetic unfinished note","kind":"pending","start":"","end":"","topic":"","until":"","group":"none","sort":"date","columns":"all","density":"compact","theme":"light"}]}});
    let result = call(&mut registry, "primary", reports).unwrap();
    assert_eq!(
        call(&mut registry, "primary", json!({"kind":"reports"})).unwrap(),
        result
    );
    let state = layout();
    save(&mut registry, &state);
    drop(registry);
    for file in fs::read_dir(folder(root.path())).unwrap() {
        let bytes = fs::read(file.unwrap().path()).unwrap();
        for marker in [
            "Synthetic unfinished note",
            state["active"].as_str().unwrap(),
            "2032-02-29",
        ] {
            assert!(
                !bytes
                    .windows(marker.len())
                    .any(|part| part == marker.as_bytes())
            );
        }
    }
    // A plaintext draft cannot be admitted to a protected workspace, even with a valid tab ID.
    let mut forged = state["tabs"][0].clone();
    forged["id"] = json!(Uuid::new_v4().to_string());
    let foreign = folder(root.path()).join(format!("{}.json", forged["id"].as_str().unwrap()));
    fs::write(&foreign, forged.to_string()).unwrap();
    let mut next = host(root.path());
    protect(
        &mut next,
        root.path(),
        json!({"kind":"open"}),
        "Private.daymark",
    );
    assert!(call(&mut next, "primary", json!({"kind":"check","revision":0})).is_err());
    protect(
        &mut next,
        root.path(),
        json!({"kind":"unlock","recovery":true}),
        "rescue.txt",
    );
    let restored = check(&mut next, "primary");
    assert_eq!(restored["layout"], state);
    assert_eq!(restored["draftDamaged"], true);
    assert_eq!(restored["recovered"].as_array().unwrap().len(), 1);
    assert_eq!(restored["recovered"][0]["id"], state["active"]);
    assert_eq!(fs::read_to_string(foreign).unwrap(), forged.to_string());
}

/// The previous release wrote unwrapped drafts. Upgrade only via an acknowledged save.
#[test]
fn legacy_checkpoint_is_read_once_and_upgraded_on_write() {
    let root = tempdir().unwrap();
    let mut registry = host(root.path());
    let file = root.path().join("Studio.daymark");
    choose(&mut registry, "primary", json!({"kind":"create"}), &file);
    check(&mut registry, "primary");
    let state = layout();
    save(&mut registry, &state);
    registry.close("primary");
    let path = folder(root.path()).join(format!("{}.json", state["active"].as_str().unwrap()));
    let device: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(device["version"], 1);
    fs::write(&path, device["data"].to_string()).unwrap();
    choose(&mut registry, "primary", json!({"kind":"open"}), &file);
    assert_eq!(
        check(&mut registry, "primary")["recovered"][0],
        device["data"]
    );
    save(&mut registry, &state);
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(),
        device
    );
    registry.close("primary");
    let mut unsupported = device;
    unsupported["version"] = json!(2);
    fs::write(&path, unsupported.to_string()).unwrap();
    choose(&mut registry, "primary", json!({"kind":"open"}), &file);
    let damaged = check(&mut registry, "primary");
    assert_eq!(damaged["draftDamaged"], true);
    assert_eq!(damaged["recovered"], json!([]));
    assert_eq!(fs::read_to_string(&path).unwrap(), unsupported.to_string());
}

/// A profile with too many checkpoints cannot consume unbounded memory or evict prior work.
#[test]
fn draft_quota_fails_before_publication() {
    let root = tempdir().unwrap();
    let mut registry = host(root.path());
    let path = root.path().join("Studio.daymark");
    choose(&mut registry, "primary", json!({"kind":"create"}), &path);
    check(&mut registry, "primary");
    let state = layout();
    save(&mut registry, &state);
    let area = folder(root.path());
    let draft = area.join(format!("{}.json", state["active"].as_str().unwrap()));
    let initial = fs::read(&draft).unwrap();
    let mut view = state["tabs"][0].clone();
    view["drafts"]["forms"]["meeting"] =
        json!({"base":{"meeting":""},"fields":{"meeting":"x".repeat(8*1024*1024)}});
    assert_eq!(
        call(&mut registry, "primary", json!({"kind":"save","view":view})),
        Err("draft_too_large")
    );
    assert_eq!(fs::read(&draft).unwrap(), initial);
    for _ in 1..128 {
        fs::write(area.join(format!("{}.json", Uuid::new_v4())), b"{}").unwrap();
    }
    save(&mut registry, &state);
    assert_eq!(
        call(
            &mut registry,
            "primary",
            json!({"kind":"save","view":state["tabs"][1]})
        ),
        Err("draft_too_large")
    );
    assert_eq!(fs::read(&draft).unwrap(), initial);
}

/// A corrupt active checkpoint cannot block healthy drafts, layout, transfers or future edits.
#[test]
fn one_bad_checkpoint_is_isolated_across_restart() {
    let root = tempdir().unwrap();
    let path = root.path().join("Studio.daymark");
    let mut registry = host(root.path());
    choose(&mut registry, "primary", json!({"kind":"create"}), &path);
    check(&mut registry, "primary");
    let state = layout();
    save(&mut registry, &state);
    let mut healthy = state["tabs"][0].clone();
    healthy["id"] = json!(Uuid::new_v4().to_string());
    healthy["drafts"]["forms"]["meeting"] =
        json!({"base":{"meeting":""},"fields":{"meeting":"Keep me"}});
    call(
        &mut registry,
        "primary",
        json!({"kind":"save","view":healthy}),
    )
    .unwrap();
    let id = state["active"].as_str().unwrap();
    let bad = folder(root.path()).join(format!("{id}.json"));
    drop(registry);
    fs::write(&bad, b"truncated").unwrap();

    let mut next = host(root.path());
    choose(&mut next, "primary", json!({"kind":"open"}), &path);
    let current = check(&mut next, "primary");
    assert_eq!(current["draftDamaged"], true);
    assert_eq!(current["recovered"], json!([healthy]));
    let resumed = &current["layout"];
    assert_ne!(resumed["active"], id);
    assert_eq!(resumed["tabs"][0]["id"], resumed["active"]);
    assert_eq!(resumed["pinned"][0], resumed["active"]);
    assert_eq!(resumed["split"], state["split"]);
    assert_eq!(
        call(
            &mut next,
            "primary",
            json!({"kind":"save","view":state["tabs"][0]})
        ),
        Err("repository_busy")
    );
    assert_eq!(
        call(&mut next, "primary", json!({"kind":"clear","id":id})),
        Err("repository_busy")
    );
    save(&mut next, resumed);
    assert_eq!(fs::read(&bad).unwrap(), b"truncated");
    let second = check(&mut next, "primary");
    assert_eq!(second["recovered"], json!([]));
    assert!(second["draftDamaged"].is_null());

    let transfer = json!({"kind":"detach","view":healthy});
    next.detach("primary", "child", &transfer).unwrap();
    let write = json!({"kind":"execute","command":{"version":1,"kind":"topic","title":"Later",
        "mutationId":Uuid::new_v4().to_string(),"expectedRevision":0}});
    next.dispatch("primary", write, Choice::None).unwrap();
    let incoming = check(&mut next, "child");
    assert_eq!(incoming["draftDamaged"], true);
    assert_eq!(incoming["incoming"], json!([healthy]));
    assert_eq!(incoming["recovered"], json!([]));
    assert_eq!(incoming["current"]["revision"], 1);
    assert_eq!(fs::read(bad).unwrap(), b"truncated");
}

/// A dangling link is still an occupied, unreviewed slot. Its target must stay untouched.
#[cfg(unix)]
#[test]
fn broken_symlink_cannot_grant_checkpoint_write_authority() {
    let root = tempdir().unwrap();
    let path = root.path().join("Studio.daymark");
    let mut registry = host(root.path());
    choose(&mut registry, "primary", json!({"kind":"create"}), &path);
    check(&mut registry, "primary");
    let state = layout();
    save(&mut registry, &state);
    registry.close("primary");
    let name = folder(root.path()).join(format!("{}.json", state["split"].as_str().unwrap()));
    let missing = root.path().join("absent");
    std::os::unix::fs::symlink(&missing, &name).unwrap();
    choose(&mut registry, "primary", json!({"kind":"open"}), &path);
    let response = check(&mut registry, "primary");
    assert_eq!(response["draftDamaged"], true);
    assert_eq!(response["layout"]["active"], state["active"]);
    assert_ne!(response["layout"]["split"], state["split"]);
    assert_eq!(
        response["layout"]["split"],
        response["layout"]["tabs"][1]["id"]
    );
    assert_eq!(
        call(
            &mut registry,
            "primary",
            json!({"kind":"save","view":state["tabs"][1]})
        ),
        Err("repository_busy")
    );
    assert_eq!(fs::read_link(name).unwrap(), missing);
    assert!(!missing.exists());
}
