//! Exercise a real v4 encrypted input with disposable keys and no native dialogs.
use super::{Choice, Keys, Sessions, Value, json, storage};
use crate::{meetings, recovery};
use rusqlite::Connection;
use std::{fs, path::Path};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Generate the old database in memory and persist only the original encrypted envelope.
fn legacy() -> (TempDir, Keys, String) {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let keys = Keys::provision(&root.join("primary"), &root.join("recovery"), None).unwrap();
    let marker = Uuid::new_v4().to_string();
    let mut db = Connection::open_in_memory().unwrap();
    storage::initialize_v4(&mut db).unwrap();
    meetings::execute(
        &mut db,
        json!({"version":1,"kind":"topic","title":marker,
        "expectedRevision":0,"mutationId":Uuid::new_v4().to_string()}),
    )
    .unwrap();
    storage::sealed_save(&mut db, &keys, &root.join("old.daymark")).unwrap();
    (dir, keys, marker)
}

/// Choose only the separate recovery identity from a clean session.
fn unlock(host: &mut Sessions, path: &Path, root: &Path) -> Value {
    host.dispatch(
        "A",
        json!({"kind":"protection","command":{"kind":"open"}}),
        Choice::File(path),
    )
    .unwrap();
    host.dispatch(
        "A",
        json!({"kind":"protection","command":{"kind":"unlock","recovery":true}}),
        Choice::File(&root.join("recovery")),
    )
    .unwrap()
}

/// Capture and file through the normal guarded session command on the upgraded file.
fn inbox(host: &mut Sessions, state: &Value, mut edit: Value) -> Value {
    edit["repositoryId"] = state["repositoryId"].clone();
    let command = json!({"version":1,"kind":"workflow","feature":"inbox","edit":edit,
        "expectedRevision":state["revision"],"mutationId":Uuid::new_v4().to_string()});
    host.dispatch(
        "A",
        json!({"kind":"execute","command":command}),
        Choice::None,
    )
    .unwrap()
}

/// Old images remain unchanged until native confirmation in an exclusive window.
/// The retained safety copy stays independently unlockable using the same recovery key.
#[test]
fn encrypted_upgrade_keeps_verified_v4_backup_without_unsealing_on_disk() {
    let (dir, keys, marker) = legacy();
    let path = dir.path().join("old.daymark");
    let original = fs::read(&path).unwrap();
    assert_eq!(keys.verify_copy(&original).unwrap()["revision"], 1);
    let mut host = Sessions::default();
    let profile = tempdir().unwrap();
    host.set_backup_folder(profile.path().to_owned());
    let old = unlock(&mut host, &path, dir.path());
    assert_eq!(old["schemaVersion"], 4);
    assert_eq!(old["writable"], false);
    assert_eq!(old["canUpgrade"], true);
    let command = json!({"kind":"upgrade"});
    assert_eq!(
        host.dispatch("A", command.clone(), Choice::None),
        Ok(Value::Null)
    );
    host.attach("A", "B");
    assert_eq!(
        host.dispatch("A", command.clone(), Choice::Confirmed),
        Err("repository_busy")
    );
    host.close("B");
    assert_eq!(fs::read(&path).unwrap(), original);
    let upgraded = host
        .dispatch("A", command.clone(), Choice::Confirmed)
        .unwrap();
    assert_eq!(upgraded["schemaVersion"], storage::LATEST);
    assert_eq!(upgraded["writable"], true);
    assert_eq!(upgraded["protected"], true);
    assert_eq!(upgraded["topics"], old["topics"]);
    assert_eq!(upgraded["repositoryId"], old["repositoryId"]);
    assert_eq!(
        host.dispatch("A", command, Choice::Confirmed),
        Err("upgrade_unavailable")
    );
    let captured = inbox(
        &mut host,
        &upgraded,
        json!({"kind":"capture","body":marker}),
    );
    let filed = inbox(
        &mut host,
        &captured,
        json!({"kind":"file","topicId":upgraded["topicIds"][0],"as":"task","id":captured["workflows"]["inbox"]["items"][0]["id"]}),
    );
    assert_eq!(filed["tasks"].as_array().unwrap().len(), 1);
    let point = host
        .dispatch(
            "A",
            json!({"kind":"health","command":{"kind":"point","revision":3,"target":2}}),
            Choice::None,
        )
        .unwrap();
    assert_eq!(point["counts"]["inbox"], 1);
    let restored = dir.path().join("restore.daymark");
    let recover = json!({"kind":"recover","token":point["token"],"acknowledged":true});
    host.dispatch(
        "A",
        json!({"kind":"health","command":recover}),
        Choice::File(&restored),
    )
    .unwrap();
    let backup = Path::new(upgraded["safetyBackup"].as_str().unwrap());
    assert_eq!(fs::read(backup).unwrap(), original);
    host.close("A");
    assert_eq!(unlock(&mut host, backup, dir.path())["schemaVersion"], 4);
    host.close("A");
    let saved = unlock(&mut host, &path, dir.path());
    assert_eq!(saved["revision"], 3);
    assert_eq!(saved["workflows"]["inbox"], filed["workflows"]["inbox"]);
    host.close("A");
    let previous = unlock(&mut host, &restored, dir.path());
    assert_ne!(previous["repositoryId"], saved["repositoryId"]);
    assert_eq!(
        previous["workflows"]["inbox"],
        captured["workflows"]["inbox"]
    );
    assert_eq!(previous["tasks"], json!([]));
    for entry in fs::read_dir(dir.path()).unwrap() {
        let bytes = fs::read(entry.unwrap().path()).unwrap();
        assert!(
            !bytes
                .windows(marker.len())
                .any(|part| part == marker.as_bytes())
        );
        assert!(!bytes.starts_with(b"SQLite format 3"));
    }
}

/// A missing or replaced pin, an occupied name or a changed source never permits replacement.
#[test]
fn protected_upgrade_requires_the_exact_prior_generation() {
    let (dir, keys, _) = legacy();
    let path = dir.path().join("old.daymark");
    let prior = fs::read(&path).unwrap();
    let wrong = dir.path().join("unprotected.daymark-backup");
    let owner = storage::Owner::unlock(&path, keys.clone()).unwrap();
    assert_eq!(recovery::upgrade(owner, &wrong), Err("protected_operation"));
    assert!(!wrong.exists());
    let mut owner = storage::Owner::unlock(&path, keys.clone()).unwrap();
    let backup = dir.path().join("existing.daymark");
    fs::write(&backup, b"occupied").unwrap();
    assert_eq!(
        recovery::upgrade_protected(&mut owner, &backup),
        Err("already_exists")
    );
    assert_eq!(fs::read(&backup).unwrap(), b"occupied");
    let pin = owner
        .pin_protected(&dir.path().join("safety.daymark"))
        .unwrap();
    let mut db = storage::private_copy(&owner.bytes().unwrap()).unwrap();
    storage::upgrade(&mut db).unwrap();
    fs::write(pin.path(), b"incomplete").unwrap();
    assert_eq!(owner.install_upgrade(db, &pin), Err("backup_failed"));
    assert_eq!(fs::read(&path).unwrap(), prior);
    fs::write(&path, keys.encrypt(b"unrelated").unwrap()).unwrap();
    assert_eq!(
        recovery::upgrade_protected(&mut owner, &dir.path().join("later.daymark")),
        Err("identity_changed")
    );
    assert!(!dir.path().join("later.daymark").exists());
    fs::write(&path, prior).unwrap();
    assert!(!owner.writable());
}
