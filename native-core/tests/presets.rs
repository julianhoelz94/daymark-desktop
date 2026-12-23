//! Exercise named workspaces through the existing tab boundary and synthetic device profiles.
use daymark_core::{
    Result,
    session::{Choice, Sessions, reconcile},
    storage::Owner,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tempfile::tempdir;
use uuid::Uuid;

/// Direct device-only state into a new disposable profile.
fn host(dir: &Path) -> Sessions {
    let mut host = Sessions::default();
    host.set_draft_folder(dir.join("device"));
    host
}

/// Supply a chosen path through the native host only.
fn pick(host: &mut Sessions, cmd: Value, path: &Path) -> Value {
    host.dispatch("main", cmd, Choice::File(path)).unwrap()
}

/// Invoke one tab operation for the primary window.
fn call(host: &mut Sessions, cmd: Value) -> Result<Value> {
    host.dispatch("main", json!({"kind":"tabs","edit":cmd}), Choice::None)
}

/// Obtain primary layout authority and any draft recovery response.
fn start(host: &mut Sessions) -> Value {
    let response = call(host, json!({"kind":"check","revision":0})).unwrap();
    assert_eq!(response["layoutEnabled"], true);
    response
}

/// Use random tab IDs, a pinned editor and a companion week.
fn layout() -> Value {
    let active = Uuid::new_v4().to_string();
    let split = Uuid::new_v4().to_string();
    let first = json!({"id":active,"topic":"*","reply":"","selected":"","view":"new-meeting",
        "calendar":{"anchor":"2032-02-29","workdays":true},"cursor":{"field":"meeting","start":2},
        "drafts":{"forms":{},"images":{}}});
    let mut second = first.clone();
    second["id"] = json!(split);
    second["view"] = json!("week");
    json!({"version":1,"active":active,"pinned":[active],"split":split,"tabs":[first,second]})
}

/// Store one complete navigation-only snapshot.
fn save(host: &mut Sessions, name: &str, state: &Value) -> Result<Value> {
    call(
        host,
        json!({"kind":"savePreset","name":name,"layout":state}),
    )
}

/// Display labels and identities must not escape to a filename or portable data.
fn excludes(file: &Path, needle: &str) {
    assert!(!file.to_string_lossy().contains(needle));
    let bytes = fs::read(file).unwrap();
    assert!(
        !bytes
            .windows(needle.len())
            .any(|part| part == needle.as_bytes())
    );
}

/// Locate just the numbered slots, excluding drafts and the automatic layout.
fn files(root: &Path) -> Vec<PathBuf> {
    let mut result = Vec::new();
    for dir in fs::read_dir(root.join("device")).unwrap() {
        for file in fs::read_dir(dir.unwrap().path()).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_some_and(|ext| ext == "preset") {
                result.push(path);
            }
        }
    }
    result.sort();
    result
}

/// Loading either layout is a read. No draft can be cleared, attached or copied implicitly.
#[test]
fn two_workspaces_survive_restart_independently_of_drafts_and_exports() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Studio.daymark");
    let mut first = host(dir.path());
    pick(&mut first, json!({"kind":"create"}), &path);
    start(&mut first);
    let bytes = fs::read(&path).unwrap();
    let (review, planning) = (layout(), layout());
    let label = Uuid::new_v4().to_string();
    let draft = Uuid::new_v4().to_string();
    let mut view = review["tabs"][0].clone();
    view["drafts"]["forms"]["meeting"] = json!({"base":{"meeting":""},"fields":{"meeting":draft}});
    call(&mut first, json!({"kind":"save","view":view})).unwrap();
    call(&mut first, json!({"kind":"layout","layout":review})).unwrap();
    save(&mut first, &label, &review).unwrap();
    save(&mut first, "Zen", &planning).unwrap();
    let selected = json!({"kind":"loadPreset","name":"Zen"});
    assert_eq!(
        call(&mut first, selected.clone()).unwrap(),
        json!({"layout":planning})
    );
    assert_eq!(fs::read(&path).unwrap(), bytes);
    for file in files(dir.path()) {
        excludes(&file, &draft);
        assert!(!file.to_string_lossy().contains(&label));
    }
    let backup = dir.path().join("backup.daymark-backup");
    pick(&mut first, json!({"kind":"backup"}), &backup);
    excludes(&backup, &label);
    excludes(&backup, planning["active"].as_str().unwrap());
    drop(first);
    let packet = reconcile::outbound(&mut Owner::open(&path).unwrap()).unwrap();
    assert!(!String::from_utf8(packet).unwrap().contains(&label));
    let mut second = host(dir.path());
    pick(&mut second, json!({"kind":"open"}), &path);
    let resumed = start(&mut second);
    assert_eq!(resumed["layout"], review);
    assert_eq!(resumed["recovered"], json!([view]));
    assert_eq!(call(&mut second, selected).unwrap()["layout"], planning);
    assert_eq!(
        call(&mut second, json!({"kind":"loadPreset","name":label})).unwrap()["layout"],
        review
    );
}

/// No named operation may select another binding, a copied repository or a second window.
#[test]
fn presets_require_primary_writable_layout_authority() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Studio.daymark");
    let other = dir.path().join("Other.daymark");
    let mut h = host(dir.path());
    pick(&mut h, json!({"kind":"create"}), &path);
    assert_eq!(
        call(&mut h, json!({"kind":"presets"})),
        Err("repository_busy")
    );
    start(&mut h);
    let state = layout();
    save(&mut h, "Private", &state).unwrap();
    h.attach("main", "second");
    h.dispatch(
        "second",
        json!({"kind":"tabs","edit":{"kind":"check","revision":0}}),
        Choice::None,
    )
    .unwrap();
    for edit in [
        json!({"kind":"presets"}),
        json!({"kind":"loadPreset","name":"Private"}),
        json!({"kind":"deletePreset","name":"Private"}),
        json!({"kind":"savePreset","name":"Private","layout":state}),
    ] {
        assert_eq!(
            h.dispatch("second", json!({"kind":"tabs","edit":edit}), Choice::None),
            Err("repository_busy")
        );
    }
    assert_eq!(
        call(&mut h, json!({"kind":"presets","recipient":"second"})),
        Err("invalid_request")
    );
    h.close("second");
    h.close("main");
    fs::copy(&path, &other).unwrap();
    pick(&mut h, json!({"kind":"open"}), &other);
    start(&mut h);
    assert_eq!(
        call(&mut h, json!({"kind":"presets"})).unwrap(),
        json!({"items":[]})
    );
    for kind in ["loadPreset", "deletePreset"] {
        assert_eq!(
            call(&mut h, json!({"kind":kind,"name":"Private"})),
            Err("out_of_scope")
        );
    }
    h.close("main");
    let legacy = dir.path().join("old.daymark");
    daymark_core::storage::initialize_v4(&mut rusqlite::Connection::open(&legacy).unwrap())
        .unwrap();
    pick(&mut h, json!({"kind":"open"}), &legacy);
    call(&mut h, json!({"kind":"check","revision":0})).unwrap();
    assert_eq!(save(&mut h, "Old", &state), Err("repository_busy"));
}

/// Reject hostile or ambiguous labels and all draft-bearing snapshots. Upsert at capacity.
#[test]
fn names_and_navigation_are_bounded_before_publication() {
    let dir = tempdir().unwrap();
    let mut h = host(dir.path());
    pick(
        &mut h,
        json!({"kind":"create"}),
        &dir.path().join("Studio.daymark"),
    );
    start(&mut h);
    let view = layout();
    for value in [
        "",
        ".",
        "..",
        " a",
        "a ",
        "a/b",
        "a\\b",
        "a\0b",
        "a\nb",
        "a\u{202e}b",
        &"🧩".repeat(65),
    ] {
        assert_eq!(save(&mut h, value, &view), Err("invalid_request"));
    }
    let mut invalid = view.clone();
    invalid["tabs"][0]["drafts"]["images"] = json!({"id":"payload"});
    assert_eq!(save(&mut h, "Invalid", &invalid), Err("invalid_request"));
    assert_eq!(
        call(&mut h, json!({"kind":"presets"})).unwrap(),
        json!({"items":[]})
    );
    let name = "🧩".repeat(64);
    save(&mut h, &name, &view).unwrap();
    for n in (1..=7).rev() {
        save(&mut h, &format!("Team {n}"), &view).unwrap();
    }
    assert_eq!(save(&mut h, "Overflow", &view), Err("preset_limit"));
    let next = layout();
    let saved = save(&mut h, &name, &next).unwrap();
    assert_eq!(
        saved["items"],
        json!([
            "Team 1", "Team 2", "Team 3", "Team 4", "Team 5", "Team 6", "Team 7", name
        ])
    );
    assert_eq!(
        call(&mut h, json!({"kind":"loadPreset","name":name})).unwrap()["layout"],
        next
    );
    let after = call(&mut h, json!({"kind":"deletePreset","name":"Team 3"})).unwrap();
    assert_eq!(after["items"].as_array().unwrap().len(), 7);
    save(&mut h, "Replacement", &view).unwrap();
    assert_eq!(files(dir.path()).len(), 8);
}

/// Revalidate envelopes and links on every use. A failed read cannot destroy a saved slot.
#[test]
fn damaged_or_misplaced_slots_are_never_overwritten() {
    let dir = tempdir().unwrap();
    let mut h = host(dir.path());
    pick(
        &mut h,
        json!({"kind":"create"}),
        &dir.path().join("Studio.daymark"),
    );
    start(&mut h);
    let state = layout();
    save(&mut h, "Review", &state).unwrap();
    save(&mut h, "Week", &state).unwrap();
    let file = &files(dir.path())[0];
    let original = fs::read(file).unwrap();
    for (field, bad) in [
        ("/scope", json!("foreign")),
        ("/data/slot", json!(6)),
        ("/data/name", json!("Week")),
        ("/data/name", json!("")),
        ("/data/layout/active", json!("missing")),
        (
            "/data/layout/tabs/0/drafts/images",
            json!({"draft":"bytes"}),
        ),
    ] {
        let mut record: Value = serde_json::from_slice(&original).unwrap();
        *record.pointer_mut(field).unwrap() = bad;
        let bytes = record.to_string().into_bytes();
        fs::write(file, &bytes).unwrap();
        assert_eq!(
            call(&mut h, json!({"kind":"presets"})),
            Err("preset_damaged")
        );
        assert_eq!(save(&mut h, "Review", &state), Err("preset_damaged"));
        assert_eq!(fs::read(file).unwrap(), bytes);
    }
    fs::write(file, b"{").unwrap();
    assert_eq!(
        call(&mut h, json!({"kind":"deletePreset","name":"Review"})),
        Err("preset_damaged")
    );
    fs::write(file, original).unwrap();
    assert_eq!(
        call(&mut h, json!({"kind":"presets"})).unwrap(),
        json!({"items":["Review","Week"]})
    );
}

/// Select a local credential or repository without passing a secret through the document.
fn protection(host: &mut Sessions, cmd: Value, path: &Path) {
    pick(host, json!({"kind":"protection","command":cmd}), path);
}

/// Both recipients can reopen the same encrypted device slots. A backup has its own scope.
#[test]
fn protected_names_and_tabs_are_sealed_and_never_follow_an_export() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let path = root.join("Private.daymark");
    let backup = root.join("Export.daymark");
    let recovery = root.join("recovery");
    let mut h = host(root);
    protection(&mut h, json!({"kind":"create"}), &path);
    protection(&mut h, json!({"kind":"key"}), &root.join("primary"));
    protection(&mut h, json!({"kind":"recovery"}), &recovery);
    start(&mut h);
    let label = Uuid::new_v4().to_string();
    let state = layout();
    save(&mut h, &label, &state).unwrap();
    pick(&mut h, json!({"kind":"backup"}), &backup);
    let file = &files(root)[0];
    for marker in [&label, state["active"].as_str().unwrap(), "2032-02-29"] {
        excludes(file, marker);
        excludes(&backup, marker);
    }
    drop(h);
    let mut next = host(root);
    for repo in [&backup, &path] {
        protection(&mut next, json!({"kind":"open"}), repo);
        assert!(call(&mut next, json!({"kind":"presets"})).is_err());
        protection(
            &mut next,
            json!({"kind":"unlock","recovery":true}),
            &recovery,
        );
        start(&mut next);
        let names = call(&mut next, json!({"kind":"presets"})).unwrap();
        if repo == &path {
            assert_eq!(names, json!({"items":[label]}));
            assert_eq!(
                call(&mut next, json!({"kind":"loadPreset","name":label})).unwrap()["layout"],
                state
            );
            fs::write(file, b"{}").unwrap();
            assert_eq!(
                call(&mut next, json!({"kind":"presets"})),
                Err("preset_damaged")
            );
        } else {
            assert_eq!(names, json!({"items":[]}));
        }
        next.close("main");
    }
}

/// Changing both recipients cannot expose, replace or block on prior-key device state.
#[test]
fn key_rotation_keeps_old_slots_separate() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut h = host(root);
    protection(
        &mut h,
        json!({"kind":"create"}),
        &root.join("Private.daymark"),
    );
    protection(&mut h, json!({"kind":"key"}), &root.join("primary"));
    protection(&mut h, json!({"kind":"recovery"}), &root.join("recovery"));
    start(&mut h);
    let state = layout();
    save(&mut h, "Private", &state).unwrap();
    let file = &files(root)[0];
    let ciphertext = fs::read(file).unwrap();
    let rotate = json!({"kind":"rotate","expectedRevision":0});
    h.dispatch(
        "main",
        json!({"kind":"protection","command":rotate}),
        Choice::None,
    )
    .unwrap();
    protection(
        &mut h,
        json!({"kind":"key","rotation":true}),
        &root.join("second"),
    );
    protection(
        &mut h,
        json!({"kind":"recovery","rotation":true}),
        &root.join("replacement"),
    );
    assert_eq!(
        call(&mut h, json!({"kind":"presets"})).unwrap(),
        json!({"items":[]})
    );
    save(&mut h, "New", &state).unwrap();
    assert_eq!(files(root).len(), 2);
    assert_eq!(fs::read(file).unwrap(), ciphertext);
}
