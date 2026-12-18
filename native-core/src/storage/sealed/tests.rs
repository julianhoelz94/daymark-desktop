//! Synthetic checks at the ciphertext publication boundary.
use super::{Keys, Owner, private_copy};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

/// An external writer can change the safety copy while the replacement is being flushed.
#[test]
fn staged_upgrade_refuses_a_changed_pin_before_rename() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("old.daymark");
    let keys =
        Keys::provision(&dir.path().join("regular"), &dir.path().join("spare"), None).unwrap();
    let mut db = rusqlite::Connection::open_in_memory().unwrap();
    crate::storage::initialize_v4(&mut db).unwrap();
    let original = keys
        .encrypt(&super::image::serialize(&mut db).unwrap())
        .unwrap();
    fs::write(&path, &original).unwrap();
    let mut owner = Owner::unlock(&path, keys.clone()).unwrap();
    let pin = owner
        .pin_protected(&dir.path().join("safety.daymark"))
        .unwrap();
    crate::storage::upgrade(&mut db).unwrap();
    let upgraded = keys
        .encrypt(&super::image::serialize(&mut db).unwrap())
        .unwrap();
    let stage = super::stage(&path, &upgraded).unwrap();
    // Even a valid ciphertext with a different schema is not the pinned generation.
    fs::write(pin.path(), &upgraded).unwrap();
    assert!(matches!(
        owner.replace_staged(stage, Some(&pin)),
        Err("backup_failed")
    ));
    assert_eq!(fs::read(path).unwrap(), original);
    assert!(owner.can_upgrade());
}

/// A foreign change detected between commit and publication must not escape in a later read.
#[test]
fn rejected_publication_reverts_the_entire_in_memory_database() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Protected.daymark");
    let keys =
        Keys::provision(&dir.path().join("regular"), &dir.path().join("spare"), None).unwrap();
    let mut owner = Owner::create_protected(&path, keys.clone()).unwrap();
    let original = fs::read(&path).unwrap();
    let copy = owner.encrypted_bytes().unwrap();
    let info = keys.verify_copy(&copy).unwrap();
    assert_eq!(info["revision"], 0);
    assert_eq!(info["repositoryId"], owner.identity().0);
    assert_ne!(original, copy);
    assert!(Owner::unlock(&path, keys.clone()).is_err());
    let db = owner.connection(true).unwrap();
    db.execute_batch(
        "CREATE TEMP TABLE flag(value INT);
     INSERT INTO flag VALUES(9);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO topic(id,title,position,color) VALUES(?,'Unacknowledged',1,'#376F9B')",
        [Uuid::new_v4().to_string()],
    )
    .unwrap();
    // Simulate a noncooperating writer using a different, valid encoding of the old image.
    fs::write(&path, &copy).unwrap();
    assert_eq!(owner.persist(), Err("identity_changed"));
    assert_eq!(fs::read(&path).unwrap(), copy);
    fs::write(&path, original).unwrap();
    let db = owner.connection(false).unwrap();
    let count: i64 = db
        .query_row("SELECT count(*) FROM topic", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
    let flag: i64 = db
        .query_row("SELECT value FROM temp.flag", [], |row| row.get(0))
        .unwrap();
    assert_eq!(flag, 9);
    owner.persist().unwrap();
    owner.restrict().unwrap();
    assert!(owner.connection(true).is_err());
    assert_eq!(owner.rotate(keys.clone()), Err("protected_operation"));
    assert_eq!(owner.set_keys(keys), Err("protected_operation"));
    assert!(owner.into_lock().is_err());
}

/// A valid age stream is insufficient evidence of a complete SQLite repository.
#[test]
fn malformed_images_and_identity_files_fail_closed() {
    let dir = tempdir().unwrap();
    let key = dir.path().join("regular");
    let spare = dir.path().join("spare");
    let keys = Keys::provision(&key, &spare, None).unwrap();
    assert!(private_copy(b"not sqlite").is_err());
    assert!(
        keys.verify_copy(&keys.encrypt(b"not sqlite").unwrap())
            .is_err()
    );
    let mut blob = keys.encrypt(b"secret").unwrap();
    blob.truncate(blob.len() / 2);
    assert_eq!(keys.decrypt(&blob), Err("protection_key"));
    let mut invalid = fs::read(&key).unwrap();
    invalid.extend_from_slice(b"Unexpected\n");
    fs::write(&key, &invalid).unwrap();
    assert!(Keys::load(&key, None).is_err());
    assert!(Keys::load(dir.path(), None).is_err());
}

/// Only a committed, current and bounded SQLite image is eligible for publication.
#[test]
fn snapshots_refuse_uncommitted_work_unsupported_history_and_oversized_input() {
    let mut db = rusqlite::Connection::open_in_memory().unwrap();
    crate::storage::initialize_v3(&mut db).unwrap();
    db.execute_batch("BEGIN").unwrap();
    assert!(matches!(super::image::serialize(&mut db), Err("busy")));
    db.execute_batch("ROLLBACK").unwrap();
    let raw = super::image::serialize(&mut db).unwrap();
    assert!(matches!(private_copy(&raw), Err("incompatible_reader")));
    let dir = tempdir().unwrap();
    let path = dir.path().join("oversized.daymark");
    fs::File::create(&path)
        .unwrap()
        .set_len(crate::storage::keys::MAX_CIPHER as u64 + 1)
        .unwrap();
    assert!(matches!(super::image::read(&path), Err("protection_size")));
}

/// A directory sync failure after replacing ciphertext must never resurrect the old identity.
#[test]
fn rotation_keeps_new_keys_and_lease_when_durability_is_uncertain() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Protected.daymark");
    let old =
        Keys::provision(&dir.path().join("old"), &dir.path().join("old-spare"), None).unwrap();
    let recovery = dir.path().join("new-spare");
    let new = Keys::provision(&dir.path().join("new"), &recovery, None).unwrap();
    let mut owner = Owner::create_protected(&path, old.clone()).unwrap();
    let original = fs::read(&path).unwrap();
    let result = owner.replace_and_confirm(new.clone(), |file| {
        file.check().unwrap();
        assert_ne!(fs::read(&path).unwrap(), original);
        Err("storage_error")
    });
    assert_eq!(result, Err("protection_unconfirmed"));
    let published = fs::read(&path).unwrap();
    assert_eq!(owner.sealed.as_ref().unwrap().bytes, published);
    assert!(old.verify_copy(&published).is_err());
    assert!(owner.keys().unwrap().verify_copy(&published).is_ok());
    assert!(matches!(Owner::unlock(&path, new), Err("locked")));
    assert!(!owner.writable());
    assert!(matches!(
        owner.connection(false),
        Err("protected_operation")
    ));
    assert_eq!(owner.rotate(old), Err("protected_operation"));
    drop(owner);
    Owner::unlock(&path, Keys::load(&recovery, None).unwrap()).unwrap();
}

/// A final lease check can fail after commit. Keep the edit and require an independent reopen.
#[test]
fn post_commit_lease_error_never_reverts_an_edit() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Protected.daymark");
    let keys =
        Keys::provision(&dir.path().join("normal"), &dir.path().join("spare"), None).unwrap();
    let mut owner = Owner::create_protected(&path, keys.clone()).unwrap();
    let id = Uuid::new_v4().to_string();
    owner
        .connection(true)
        .unwrap()
        .execute(
            "INSERT INTO topic(id,title,position,color) VALUES(?,'After rename',1,'#376F9B')",
            [&id],
        )
        .unwrap();
    let sidecar = dir.path().join("Protected.daymark-journal");
    let result = owner.persist_with(|file| {
        fs::write(&sidecar, []).unwrap();
        file.confirm()
    });
    assert_eq!(result, Err("protection_unconfirmed"));
    fs::remove_file(sidecar).unwrap();
    assert!(matches!(owner.connection(true), Err("protected_operation")));
    assert_eq!(owner.persist(), Err("protected_operation"));
    let stored = |db: &rusqlite::Connection| {
        db.query_row("SELECT id FROM topic", [], |row| row.get::<_, String>(0))
            .unwrap()
    };
    assert_eq!(stored(&owner.db), id);
    drop(owner);
    let mut recovered = Owner::unlock(&path, keys).unwrap();
    assert_eq!(stored(recovered.connection(false).unwrap()), id);
}
