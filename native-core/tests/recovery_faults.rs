//! Exercise corruption, concurrency and publication failure without any private repositories.

use daymark_core::{recovery, storage::Owner};
use rusqlite::Connection;
use serde_json::Value;
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

/// Review tokens are only returned after verifying the selected file.
fn token(value: &Value) -> &str {
    value["token"].as_str().unwrap()
}

#[test]
fn edit_overlapping_an_online_backup_cannot_leak_an_uncommitted_record() {
    let dir = tempdir().unwrap();
    let live = dir.path().join("live.daymark");
    let backup = dir.path().join("committed.daymark-backup");
    let mut owner = Owner::create(&live).unwrap();
    let reader = owner.connection(false).unwrap();
    // Model an overlapping SQLite writer independently of the host's additional mutex.
    let mut external = Connection::open(&live).unwrap();
    let write = external.transaction().unwrap();
    write
        .execute(
            "INSERT INTO topic(id,title) VALUES(?,'Pending')",
            [Uuid::new_v4().to_string()],
        )
        .unwrap();
    let result = recovery::snapshot(reader, &backup).unwrap();
    write.commit().unwrap();
    drop(external);
    drop(owner);
    assert_eq!(result["revision"], 0);
    assert_eq!(result["counts"]["topic"], 0);
    assert_eq!(recovery::preview(&live).unwrap()["counts"]["topic"], 1);
    assert_eq!(recovery::preview(&backup).unwrap(), result);
}

#[test]
fn reject_torn_header_swapped_input_and_tampered_timestamp_or_content() {
    let dir = tempdir().unwrap();
    let first = dir.path().join("one.daymark");
    let second = dir.path().join("two.daymark");
    let selected = dir.path().join("selected.daymark-backup");
    let swapped = dir.path().join("other.daymark-backup");
    let output = dir.path().join("new.daymark");
    let mut a = Owner::create(&first).unwrap();
    let mut b = Owner::create(&second).unwrap();
    let initial = recovery::snapshot(a.connection(false).unwrap(), &selected).unwrap();
    let original = fs::read(&selected).unwrap();
    for length in [0, 5, 23, 55, 1024, original.len() - 1] {
        fs::write(&selected, &original[..length]).unwrap();
        assert_eq!(recovery::preview(&selected), Err("invalid_backup"));
    }
    for position in [0, 23, 31, 256, original.len() - 1] {
        let mut bytes = original.clone();
        bytes[position] ^= 1;
        fs::write(&selected, bytes).unwrap();
        assert_eq!(recovery::preview(&selected), Err("invalid_backup"));
    }
    let different = recovery::snapshot(b.connection(false).unwrap(), &swapped).unwrap();
    fs::copy(&swapped, &selected).unwrap();
    assert_eq!(
        recovery::preview_records(&selected, token(&initial)),
        Err("source_changed")
    );
    assert_eq!(
        recovery::independent_copy(&selected, token(&initial), &output),
        Err("source_changed")
    );
    assert_eq!(
        recovery::compare(a.connection(false).unwrap(), &selected, token(&different)),
        Err("different_repository")
    );
    assert!(!output.exists());
}

#[test]
fn broken_foreign_keys_attachments_or_unknown_tables_cannot_be_published() {
    let dir = tempdir().unwrap();
    for damage in [
        "PRAGMA foreign_keys=OFF; INSERT INTO meeting(id,topic_id,title) VALUES('bad','missing','Sample')",
        "INSERT INTO resource_blob VALUES('incorrect',X'00FF',2)",
        "CREATE TABLE remote_queue(id TEXT)",
        "UPDATE repository SET reader_features=4",
        "UPDATE schema_history SET checksum=hex(randomblob(32))",
    ] {
        let folder = tempfile::tempdir_in(dir.path()).unwrap();
        let db_path = folder.path().join("damaged.daymark");
        let backup = folder.path().join("bad.daymark-backup");
        let mut owner = Owner::create(&db_path).unwrap();
        let db = owner.connection(true).unwrap();
        db.execute_batch(damage).unwrap();
        assert!(recovery::snapshot(db, &backup).is_err());
        assert!(!backup.exists());
        drop(owner);
        let before = fs::read(&db_path).unwrap();
        assert!(recovery::preview(&db_path).is_err());
        assert_eq!(fs::read(&db_path).unwrap(), before);
        assert_eq!(folder.path().read_dir().unwrap().count(), 1);
    }
}

#[test]
fn readonly_unknown_writer_cannot_be_copied_or_installed() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("readable.daymark");
    let live = dir.path().join("live.daymark");
    let output = dir.path().join("copy.daymark");
    drop(Owner::create(&source).unwrap());
    fs::copy(&source, &live).unwrap();
    Connection::open(&source)
        .unwrap()
        .execute("UPDATE repository SET min_writer=99", [])
        .unwrap();
    let readable = recovery::preview(&source).unwrap();
    let mut owner = Owner::open(&live).unwrap();
    assert_eq!(
        recovery::compare(owner.connection(false).unwrap(), &source, token(&readable)),
        Err("incompatible_writer")
    );
    assert_eq!(
        recovery::independent_copy(&source, token(&readable), &output),
        Err("incompatible_writer")
    );
    assert!(!output.exists());
}

#[test]
fn failed_copy_and_failed_recovery_record_preserve_previous_verified_versions() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("live.daymark");
    let backup = dir.path().join("verified.daymark-backup");
    let next = dir.path().join("next.daymark-backup");
    let mut owner = Owner::create(&path).unwrap();
    let db = owner.connection(false).unwrap();
    let result = recovery::snapshot(db, &backup).unwrap();
    let previous = fs::read(&backup).unwrap();
    let original = fs::read(&path).unwrap();
    assert_eq!(recovery::snapshot(db, &backup), Err("destination_exists"));
    let missing = dir.path().join("missing/failed.daymark-backup");
    assert_eq!(recovery::snapshot(db, &missing), Err("recovery_io"));
    let comparison = recovery::compare(db, &backup, token(&result)).unwrap();
    fs::write(next.with_added_extension("recovery.json"), b"occupied").unwrap();
    assert_eq!(
        recovery::replace(
            owner,
            &backup,
            token(&result),
            token(&comparison["current"]),
            &next
        ),
        Err("destination_exists")
    );
    assert_eq!(fs::read(&backup).unwrap(), previous);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(
        recovery::preview(&next).unwrap()["repositoryId"],
        result["repositoryId"]
    );
    let copy = dir.path().join("copy.daymark");
    fs::write(dir.path().join("copy.daymark-journal"), b"unresolved").unwrap();
    assert_eq!(
        recovery::independent_copy(&backup, token(&result), &copy),
        Err("interrupted")
    );
    assert!(!copy.exists());
}

#[test]
fn hard_linked_original_cannot_leave_behind_a_stale_writable_fork() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("live.daymark");
    let alias = dir.path().join("alias.daymark");
    let backup = dir.path().join("checked.daymark-backup");
    let pin = dir.path().join("protected.daymark-backup");
    drop(Owner::create(&path).unwrap());
    let mut owner = Owner::open(&path).unwrap();
    let db = owner.connection(false).unwrap();
    let selected = recovery::snapshot(db, &backup).unwrap();
    let comparison = recovery::compare(db, &backup, token(&selected)).unwrap();
    fs::hard_link(&path, &alias).unwrap();
    let result = recovery::replace(
        owner,
        &backup,
        token(&selected),
        token(&comparison["current"]),
        &pin,
    );
    assert_eq!(result, Err("unsafe_path"));
    assert_eq!(fs::read(&path).unwrap(), fs::read(&alias).unwrap());
}

/// macOS commonly resolves /var through /private/var. Keep NOFOLLOW on the final component.
#[cfg(unix)]
#[test]
fn symlinked_parent_allows_checked_staging_without_following_output_links() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("live.daymark");
    let alias = dir.path().join("alias");
    std::os::unix::fs::symlink(dir.path(), &alias).unwrap();
    let backup = alias.join("verified.daymark-backup");
    let mut owner = Owner::create(&source).unwrap();
    let result = recovery::snapshot(owner.connection(false).unwrap(), &backup).unwrap();
    assert_eq!(recovery::preview(&backup).unwrap(), result);
    let output = alias.join("independent.daymark");
    recovery::independent_copy(&backup, token(&result), &output).unwrap();
    assert!(Owner::open(&output).unwrap().writable());
    let link = alias.join("existing.daymark");
    std::os::unix::fs::symlink(&source, &link).unwrap();
    assert_eq!(
        recovery::independent_copy(&backup, token(&result), &link),
        Err("destination_exists")
    );
}
