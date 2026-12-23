//! Exercise window-scoped revision checks, handoff and durable draft recovery.
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use std::path::Path;
use tempfile::tempdir;
use uuid::Uuid;

/// Configure a device-only profile separately from the repository directory.
fn host(folder: &Path) -> Sessions {
    let mut registry = Sessions::default();
    registry.set_draft_folder(folder.join("drafts"));
    registry
}

/// Choose a file in a trusted, synthetic dialog.
fn file(registry: &mut Sessions, label: &str, kind: &str, path: &Path) -> Value {
    registry
        .dispatch(label, json!({"kind":kind}), Choice::File(path))
        .unwrap()
}

/// Invoke an operation through the same envelope as the desktop.
fn call(registry: &mut Sessions, label: &str, edit: Value) -> Result<Value> {
    registry.dispatch(label, json!({"kind":"tabs","edit":edit}), Choice::None)
}

/// Fetch changes for exactly one binding.
fn check(registry: &mut Sessions, label: &str, revision: u64) -> Value {
    call(registry, label, json!({"kind":"check","revision":revision})).unwrap()
}

/// Create a transfer carrying a draft, selection and a calendar filter.
fn view() -> Value {
    json!({"id":Uuid::new_v4().to_string(),"topic":"*","reply":"","selected":"","view":"new-meeting",
           "calendar":{"anchor":"2032-01-02","workdays":true},"cursor":{"field":"reply","start":2,"end":6},
           "drafts":{"forms":{"meeting:*":{"base":{"reply":""},"fields":{"reply":"Entwurf über den Fluß"},
               "retry":{"expectedRevision":1,"mutationId":Uuid::new_v4().to_string()}}},"images":{}}})
}

/// A revision is visible through equivalent paths, never through an unrelated equal filename.
#[test]
fn two_files_and_three_windows() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Morgen.daymark");
    let other = dir.path().join("elsewhere");
    std::fs::create_dir(&other).unwrap();
    let mut app = host(dir.path());
    let a = file(&mut app, "A", "create", &path);
    let b = file(&mut app, "B", "open", &dir.path().join("./Morgen.daymark"));
    let c = file(&mut app, "C", "create", &other.join("Morgen.daymark"));
    assert_eq!(a, b);
    assert_ne!(a["repositoryId"], c["repositoryId"]);
    assert_eq!(a["fileName"], c["fileName"]);
    let change = json!({"kind":"execute","command":{"kind":"topic","version":1,"expectedRevision":0,
                      "title":"Studio","mutationId":Uuid::new_v4().to_string()}});
    let next = app.dispatch("B", change, Choice::None).unwrap();
    app.close("B");
    assert_eq!(check(&mut app, "A", 0)["current"], next);
    assert!(check(&mut app, "A", 1)["current"].is_null());
    let empty =
        json!({"current":null,"recovered":[],"incoming":[],"returning":false,"layoutEnabled":true});
    assert_eq!(check(&mut app, "C", 0), empty);
    assert_eq!(
        call(&mut app, "B", json!({"kind":"check","revision":0})),
        Err("no_repository")
    );
}

/// Retain checkpoint ownership on a failed native build. No recipient is chosen by the renderer.
#[test]
fn detach_and_return() {
    let dir = tempdir().unwrap();
    let mut app = host(dir.path());
    let path = dir.path().join("A.daymark");
    file(&mut app, "A", "create", &path);
    let tab = view();
    let save = json!({"kind":"save","view":tab});
    let edit = json!({"kind":"detach","view":tab});
    call(&mut app, "A", save.clone()).unwrap();
    assert_eq!(app.detach("A", "A", &edit), Err("repository_busy"));
    assert!(app.detach("A", "B", &save).is_err());
    assert!(call(&mut app, "A", edit.clone()).is_err());
    app.detach("A", "B", &edit).unwrap();
    app.undo_detach("A", "B");
    call(&mut app, "A", save.clone()).unwrap();
    app.detach("A", "C", &edit).unwrap();
    assert_eq!(call(&mut app, "A", save.clone()), Err("repository_busy"));
    let transferred = check(&mut app, "C", 0);
    assert_eq!(transferred["incoming"], json!([tab]));
    assert_eq!(transferred["returning"], true);
    assert_eq!(transferred["recovered"], json!([]));
    let clear = json!({"kind":"clear","id":tab["id"]});
    assert!(call(&mut app, "A", clear.clone()).is_err());
    assert!(
        call(
            &mut app,
            "C",
            json!({"kind":"return","view":tab,"window":"D"})
        )
        .is_err()
    );
    call(&mut app, "C", json!({"kind":"return","view":tab})).unwrap();
    assert_eq!(check(&mut app, "A", 0)["incoming"], json!([tab]));
    assert_eq!(check(&mut app, "A", 0)["incoming"], json!([]));
    call(&mut app, "A", clear).unwrap();
    call(&mut app, "A", json!({"kind":"leave"})).unwrap();
    assert_eq!(check(&mut app, "C", 0)["returning"], false);
    assert_eq!(
        call(&mut app, "C", json!({"kind":"return","view":tab})),
        Err("tab_parent_closed")
    );
}

/// Restart without cleanup. Only the latest complete checkpoint can be recovered, once.
#[test]
fn recover_latest_and_discard() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("A.daymark");
    let mut app = host(dir.path());
    file(&mut app, "A", "create", &path);
    let before = std::fs::read(&path).unwrap();
    let mut tab = view();
    call(&mut app, "A", json!({"kind":"save","view":tab})).unwrap();
    tab["drafts"]["forms"]["meeting:*"]["fields"]["reply"] = json!("Neuer Entwurf");
    call(&mut app, "A", json!({"kind":"save","view":tab})).unwrap();
    drop(app);
    let mut restart = host(dir.path());
    file(&mut restart, "B", "open", &path);
    restart.attach("B", "C");
    assert!(call(&mut restart, "C", json!({"kind":"clear","id":tab["id"]})).is_err());
    assert_eq!(check(&mut restart, "B", 0)["recovered"], json!([tab]));
    assert_eq!(check(&mut restart, "C", 0)["recovered"], json!([]));
    call(&mut restart, "B", json!({"kind":"clear","id":tab["id"]})).unwrap();
    restart.close("B");
    restart.attach("C", "D");
    assert_eq!(check(&mut restart, "D", 0)["recovered"], json!([]));
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

/// Reject malformed, oversized and corrupted drafts. No edit may become a filesystem selection.
#[test]
fn unsafe_drafts_are_never_adopted() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("A.daymark");
    let mut app = host(dir.path());
    file(&mut app, "A", "create", &path);
    let mut tab = view();
    for invalid in ["../path", "00000000-0000-0000-0000-000000000000"] {
        assert!(call(&mut app, "A", json!({"kind":"clear","id":invalid})).is_err());
    }
    let backup = dir.path().join("a.daymark-backup");
    file(&mut app, "A", "backup", &backup);
    file(&mut app, "A", "preview", &backup);
    assert!(
        app.detach("A", "B", &json!({"kind":"detach","view":tab}))
            .is_err()
    );
    app.dispatch("A", json!({"kind":"cancelPreview"}), Choice::None)
        .unwrap();
    tab["view"] = json!("unknown");
    assert!(call(&mut app, "A", json!({"kind":"save","view":tab})).is_err());
    tab["view"] = json!("week");
    tab["cursor"]["field"] = json!("X".repeat(8 * 1024 * 1024));
    assert_eq!(
        call(&mut app, "A", json!({"kind":"save","view":tab})),
        Err("draft_too_large")
    );
    tab["cursor"] = json!({});
    call(&mut app, "A", json!({"kind":"save","view":tab})).unwrap();
    app.close("A");
    let folder = std::fs::read_dir(dir.path().join("drafts"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let draft = folder.join(format!("{}.json", tab["id"].as_str().unwrap()));
    for input in [Some(String::from("broken")), Some(view().to_string()), None] {
        app.close("A");
        if let Some(raw) = input {
            std::fs::write(&draft, raw).unwrap();
        } else {
            std::fs::remove_file(&draft).unwrap();
            std::fs::create_dir(&draft).unwrap();
        }
        file(&mut app, "A", "open", &path);
        let response = check(&mut app, "A", 0);
        assert_eq!(response["draftDamaged"], true);
        assert_eq!(response["recovered"], json!([]));
        assert_eq!(
            call(&mut app, "A", json!({"kind":"clear","id":tab["id"]})),
            Err("repository_busy")
        );
    }
}
