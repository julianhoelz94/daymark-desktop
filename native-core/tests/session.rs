//! Exercise the real host dispatch boundary with fresh user-selected paths.

use daymark_core::{
    Result,
    session::{Choice, Sessions, operation},
    storage::{Owner, initialize_v1},
};
use serde_json::{Value, json};
use std::path::Path;
use tempfile::tempdir;
use uuid::Uuid;

/// Send a file operation from a real, distinct window binding.
fn file(host: &mut Sessions, label: &str, kind: &str, path: &Path) -> Result<Value> {
    host.dispatch(label, json!({"kind":kind}), Choice::File(path))
}

/// Advance the chosen repository using a unique intent and generated topic.
fn change(host: &mut Sessions, label: &str, revision: u64) -> Result<Value> {
    let command = json!({"kind":"topic","version":1,"expectedRevision":revision,
        "mutationId":Uuid::new_v4().to_string(),"title":format!("Übung {}",Uuid::new_v4())});
    host.dispatch(
        label,
        json!({"kind":"execute","command":command}),
        Choice::None,
    )
}

/// Read the current saved state through a particular window.
fn current(host: &mut Sessions, label: &str) -> Value {
    host.dispatch(label, json!({"kind":"current"}), Choice::None)
        .unwrap()
}

/// Reject additional routing fields before opening a dialog or running a write.
#[test]
fn strict_boundaries() {
    for invalid in [
        json!(false),
        json!({}),
        json!({"kind":"invented"}),
        json!({"kind":"open","path":"other"}),
        json!({"kind":"execute"}),
        json!({"kind":"execute","command":null}),
        json!({"kind":"execute","command":{},"window":"other"}),
    ] {
        assert_eq!(operation(&invalid), Err("invalid_request"));
    }
    let mut host = Sessions::default();
    assert!(current(&mut host, "A").is_null());
    assert_eq!(change(&mut host, "A", 0), Err("no_repository"));
    for kind in [
        "create",
        "open",
        "preview",
        "backup",
        "replace",
        "upgrade",
        "copy",
        "newWindow",
    ] {
        assert!(
            host.dispatch("A", json!({"kind":kind}), Choice::None)
                .unwrap()
                .is_null()
        );
    }
    assert!(
        host.dispatch("A", json!({"kind":"backup"}), Choice::Confirmed)
            .is_err()
    );
}

/// A second caller shares committed state but retains a separate revision guard.
#[test]
fn two_windows_and_an_independent_file() {
    let folder = tempdir().unwrap();
    let original = folder.path().join("Übung one.daymark");
    let other = folder.path().join("二.daymark");
    let mut host = Sessions::default();
    let first = file(&mut host, "A", "create", &original).unwrap();
    host.attach("A", "B");
    assert_eq!(current(&mut host, "B"), first);
    let alias = folder.path().join(".").join("Übung one.daymark");
    assert_eq!(file(&mut host, "alias", "open", &alias).unwrap(), first);
    host.close("alias");
    let third = file(&mut host, "C", "create", &other).unwrap();
    assert_ne!(third["repositoryId"], first["repositoryId"]);
    assert_eq!(file(&mut host, "A", "open", &other), Err("invalid_request"));
    assert_eq!(change(&mut host, "B", 0).unwrap(), current(&mut host, "A"));
    assert_eq!(change(&mut host, "A", 0), Err("stale_revision"));
    assert_eq!(current(&mut host, "C"), third);
    let altered = json!({"kind":"execute","command":{"kind":"read","version":1,"repositoryId":third["repositoryId"]}});
    assert!(host.dispatch("A", altered, Choice::None).is_err());
    host.dispatch("B", json!({"kind":"close"}), Choice::None)
        .unwrap();
    assert!(Owner::open(&original).is_err());
    host.close("A");
    let reopened = file(&mut host, "D", "open", &original).unwrap();
    assert_eq!(reopened["revision"], 1);
    assert_eq!(reopened["repositoryId"], first["repositoryId"]);
    assert_eq!(reopened["schemaVersion"], first["schemaVersion"]);
}

/// A distinct physical copy with a duplicate identity must remain read-only.
#[test]
fn duplicate_is_read_only() {
    let folder = tempdir().unwrap();
    let original = folder.path().join("first.daymark");
    let other = folder.path().join("second.daymark");
    drop(Owner::create(&original).unwrap());
    std::fs::copy(&original, &other).unwrap();
    let mut host = Sessions::default();
    file(&mut host, "A", "open", &original).unwrap();
    let copy = file(&mut host, "B", "open", &other).unwrap();
    assert_eq!(copy["writable"], false);
    assert_eq!(change(&mut host, "B", 0), Err("read_only"));
    assert_eq!(change(&mut host, "A", 0).unwrap()["revision"], 1);
}

/// Cancellation and a separate copy cannot change the active file.
#[test]
fn offline_copy() {
    let folder = tempdir().unwrap();
    let original = folder.path().join("first.daymark");
    let other = folder.path().join("second.daymark");
    let backup = folder.path().join("first.daymark-backup");
    let mut host = Sessions::default();
    file(&mut host, "A", "create", &original).unwrap();
    let saved = change(&mut host, "A", 0).unwrap();
    let receipt = file(&mut host, "A", "backup", &backup).unwrap();
    assert_eq!(receipt["revision"], 1);
    assert!(receipt["time"].is_number());
    let bytes = std::fs::read(&original).unwrap();
    let preview = file(&mut host, "B", "preview", &backup).unwrap();
    assert_eq!(preview["snapshot"]["topics"], saved["topics"]);
    assert_eq!(preview["snapshot"]["writable"], false);
    assert!(preview.get("differences").is_none());
    host.dispatch("B", json!({"kind":"cancelPreview"}), Choice::None)
        .unwrap();
    assert_eq!(file(&mut host, "B", "copy", &other), Err("no_preview"));
    file(&mut host, "B", "preview", &backup).unwrap();
    let copy = file(&mut host, "B", "copy", &other).unwrap();
    assert_ne!(saved["repositoryId"], copy["repositoryId"]);
    assert_eq!(copy["topics"], saved["topics"]);
    file(&mut host, "B", "preview", &backup).unwrap();
    assert_eq!(
        install(&mut host, "B", "replace"),
        Err("different_repository")
    );
    assert_eq!(std::fs::read(&original).unwrap(), bytes);
}

/// Supply the separate native confirmation for one protected operation.
fn install(host: &mut Sessions, label: &str, kind: &str) -> Result<Value> {
    host.dispatch(label, json!({"kind":kind}), Choice::Confirmed)
}

/// Replacing requires an exclusive, fresh comparison and a new safety backup.
#[test]
fn reviewed_revision() {
    let folder = tempdir().unwrap();
    let original = folder.path().join("first.daymark");
    let backup = folder.path().join("first.daymark-backup");
    let mut host = Sessions::default();
    file(&mut host, "A", "create", &original).unwrap();
    file(&mut host, "A", "backup", &backup).unwrap();
    assert_eq!(install(&mut host, "A", "replace"), Err("no_preview"));
    let preview = file(&mut host, "A", "preview", &backup).unwrap();
    assert!(preview["differences"].is_array());
    host.attach("A", "B");
    assert_eq!(install(&mut host, "A", "replace"), Err("repository_busy"));
    change(&mut host, "B", 0).unwrap();
    host.close("B");
    assert_eq!(install(&mut host, "A", "replace"), Err("target_changed"));
    assert_eq!(current(&mut host, "A")["revision"], 1);
    file(&mut host, "A", "preview", &backup).unwrap();
    let recovered = install(&mut host, "A", "replace").unwrap();
    assert_eq!(recovered["revision"], 0);
    let safety = Path::new(recovered["safetyBackup"].as_str().unwrap());
    assert_eq!(
        file(&mut host, "B", "preview", safety).unwrap()["snapshot"]["revision"],
        1
    );
}

/// Only a supported legacy file can be upgraded with explicit protection.
#[test]
fn protected_upgrade() {
    let folder = tempdir().unwrap();
    let path = folder.path().join("old.daymark");
    initialize_v1(&mut rusqlite::Connection::open(&path).unwrap()).unwrap();
    let mut host = Sessions::default();
    let before = file(&mut host, "A", "open", &path).unwrap();
    assert_eq!(before["canUpgrade"], true);
    let after = install(&mut host, "A", "upgrade").unwrap();
    assert_eq!(after["schemaVersion"], daymark_core::storage::LATEST);
    assert_eq!(before["repositoryId"], after["repositoryId"]);
    assert_eq!(after["writable"], true);
    assert_eq!(
        install(&mut host, "A", "upgrade"),
        Err("upgrade_unavailable")
    );
}

/// A late SQLite sidecar prevents both replacement and rebinding, even on a locked Windows file.
#[test]
fn interrupted_file_retires_the_preview_and_window() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("open.daymark");
    let backup = dir.path().join("snapshot.daymark-backup");
    let mut host = Sessions::default();
    file(&mut host, "A", "create", &path).unwrap();
    file(&mut host, "A", "backup", &backup).unwrap();
    file(&mut host, "A", "preview", &backup).unwrap();
    let before = std::fs::read(&path).unwrap();
    let wal = dir.path().join("open.daymark-wal");
    std::fs::write(&wal, b"interrupted").unwrap();
    assert_eq!(install(&mut host, "A", "replace"), Err("interrupted"));
    assert_eq!(change(&mut host, "A", 0), Err("no_repository"));
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert_eq!(std::fs::read(&wal).unwrap(), b"interrupted");
}

/// Swapping the file between the comparison and confirmation must never bind a stranger's file.
#[test]
#[cfg(unix)]
fn switched_file_is_never_rebound() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("open.daymark");
    let backup = dir.path().join("snapshot.daymark-backup");
    let mut host = Sessions::default();
    file(&mut host, "A", "create", &path).unwrap();
    file(&mut host, "A", "backup", &backup).unwrap();
    file(&mut host, "A", "preview", &backup).unwrap();
    std::fs::rename(&path, dir.path().join("original.daymark")).unwrap();
    drop(Owner::create(&path).unwrap());
    let untouched = std::fs::read(&path).unwrap();
    assert_eq!(install(&mut host, "A", "replace"), Err("identity_changed"));
    assert_eq!(change(&mut host, "A", 0), Err("no_repository"));
    assert_eq!(std::fs::read(&path).unwrap(), untouched);
}

/// Only the reviewing window loses mutation authority. Compare the owner's actual head.
#[test]
fn preview_blocks_live_changes_until_cancel_even_after_failed_replacement() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("live.daymark");
    let backup = dir.path().join("before.daymark-backup");
    let unexpected = dir.path().join("unexpected.daymark-backup");
    let mut host = Sessions::default();
    file(&mut host, "A", "create", &path).unwrap();
    file(&mut host, "A", "backup", &backup).unwrap();
    host.attach("A", "B");
    change(&mut host, "B", 0).unwrap();
    let reviewed = file(&mut host, "A", "preview", &backup).unwrap();
    assert_eq!(reviewed["targetRevision"], 1);
    let unchanged = std::fs::read(&path).unwrap();
    assert_eq!(change(&mut host, "A", 1), Err("read_only"));
    assert_eq!(
        file(&mut host, "A", "backup", &unexpected),
        Err("read_only")
    );
    assert_eq!(install(&mut host, "A", "upgrade"), Err("read_only"));
    assert!(file(&mut host, "A", "preview", &unexpected).is_err());
    assert_eq!(change(&mut host, "A", 1), Err("read_only"));
    assert_eq!(std::fs::read(&path).unwrap(), unchanged);
    assert!(!unexpected.exists());
    change(&mut host, "B", 1).unwrap();
    host.close("B");
    assert_eq!(install(&mut host, "A", "replace"), Err("target_changed"));
    assert_eq!(change(&mut host, "A", 2), Err("read_only"));
    host.dispatch("A", json!({"kind":"cancelPreview"}), Choice::None)
        .unwrap();
    assert_eq!(change(&mut host, "A", 2).unwrap()["revision"], 3);
}

/// A refused swap must not recover a second copy of a draft that is still open.
#[test]
fn failed_replacement_preserves_the_live_checkpoint_lease() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("open.daymark");
    let backup = dir.path().join("snapshot.daymark-backup");
    let mut host = Sessions::default();
    host.set_draft_folder(dir.path().join("drafts"));
    file(&mut host, "A", "create", &path).unwrap();
    file(&mut host, "A", "backup", &backup).unwrap();
    let view = json!({
        "id":Uuid::new_v4().to_string(), "topic":"*", "reply":"", "selected":"",
        "view":"new-meeting", "calendar":{}, "cursor":{},
        "drafts":{"forms":{"topic":{"base":{"topic":""},"fields":{"topic":"Draft"}}},"images":{}}
    });
    let save = json!({"kind":"tabs","edit":{"kind":"save","view":view}});
    let check = json!({"kind":"tabs","edit":{"kind":"check","revision":0}});
    host.dispatch("A", check.clone(), Choice::None).unwrap();
    host.dispatch("A", save.clone(), Choice::None).unwrap();
    file(&mut host, "A", "preview", &backup).unwrap();
    host.attach("A", "B");
    change(&mut host, "B", 0).unwrap();
    host.close("B");
    assert_eq!(install(&mut host, "A", "replace"), Err("target_changed"));
    assert_eq!(
        host.dispatch("A", save.clone(), Choice::None),
        Err("read_only")
    );
    host.dispatch("A", json!({"kind":"cancelPreview"}), Choice::None)
        .unwrap();
    host.dispatch("A", save, Choice::None).unwrap();
    let resumed = host.dispatch("A", check.clone(), Choice::None).unwrap();
    assert_eq!(resumed["recovered"], json!([]));
    assert_eq!(resumed["current"]["revision"], 1);
    file(&mut host, "A", "preview", &backup).unwrap();
    install(&mut host, "A", "replace").unwrap();
    let restored = host.dispatch("A", check.clone(), Choice::None).unwrap();
    assert_eq!(restored["recovered"], json!([view]));
    let again = host.dispatch("A", check, Choice::None).unwrap();
    assert_eq!(again["recovered"], json!([]));
}
