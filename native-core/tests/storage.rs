//! Exercise the real operating-system owner and SQLite file using only generated data.

use daymark_core::storage::{Owner, initialize_v1};
use rusqlite::Connection;
use std::{fs, path::Path};
use tempfile::tempdir;

/// Mutate an isolated file, making it unsuitable to edit or open.
fn alter(path: &Path, sql: &str) {
    Connection::open(path).unwrap().execute_batch(sql).unwrap();
}

/// Confirm refused opens preserve the only copy and leave no sidecars.
fn refuses(path: &Path, code: &str) {
    let before = fs::read(path).unwrap();
    let entries = fs::read_dir(path.parent().unwrap()).unwrap().count();
    assert_eq!(Owner::open(path).err(), Some(code));
    assert_eq!(fs::read(path).unwrap(), before);
    assert_eq!(
        fs::read_dir(path.parent().unwrap()).unwrap().count(),
        entries
    );
}

/// Compatibility runs before any write, even on a writable volume.
#[test]
fn incompatible_copies_are_unchanged() {
    let folder = tempdir().unwrap();
    let original = folder.path().join("original.daymark");
    let path = folder.path().join("copy.daymark");
    drop(Owner::create(&original).unwrap());
    for (sql, code) in [
        ("UPDATE repository SET min_reader=6", "incompatible_reader"),
        (
            "UPDATE repository SET reader_features=4",
            "incompatible_reader",
        ),
        ("PRAGMA application_id=12", "unsupported_format"),
        ("UPDATE repository SET repository_id='invalid'", "corrupt"),
        ("UPDATE schema_history SET checksum='edited'", "corrupt"),
        ("ALTER TABLE meeting RENAME TO invalid", "corrupt"),
        (
            "INSERT INTO topic(id,title) VALUES ('bad','Untrusted')",
            "corrupt",
        ),
        ("PRAGMA user_version=1", "corrupt"),
        ("DELETE FROM schema_history WHERE version=2", "corrupt"),
        (
            "UPDATE schema_history SET checksum=lower(hex(randomblob(32)))",
            "corrupt",
        ),
        (
            "INSERT INTO mutation_receipt VALUES ('bad','{}',0,'{}')",
            "corrupt",
        ),
        (
            "PRAGMA foreign_keys=OFF; INSERT INTO point(id,meeting_id,text) VALUES ('x','missing','text')",
            "corrupt",
        ),
        (
            "INSERT INTO resource_blob VALUES ('wrong', X'00', 1)",
            "corrupt",
        ),
    ] {
        fs::copy(&original, &path).unwrap();
        alter(&path, sql);
        refuses(&path, code);
    }
}

/// Read-only decisions retain the original schema, version and bytes.
#[test]
fn read_only_open_is_non_mutating() {
    let folder = tempdir().unwrap();
    for (name, sql) in [
        ("writer", "UPDATE repository SET min_writer=6"),
        ("feature", "UPDATE repository SET writer_features=1"),
        (
            "future",
            "PRAGMA user_version=6; UPDATE repository SET schema_version=6; INSERT INTO schema_history(version, checksum) VALUES (6, lower(hex(randomblob(32))))",
        ),
        ("old", ""),
    ] {
        let path = folder.path().join(format!("{name}.daymark"));
        if sql.is_empty() {
            initialize_v1(&mut Connection::open(&path).unwrap()).unwrap();
        } else {
            drop(Owner::create(&path).unwrap());
            alter(&path, sql);
        }
        let before = fs::read(&path).unwrap();
        let mut owner = Owner::open(&path).unwrap();
        assert!(!owner.writable());
        assert_eq!(owner.connection(true).err(), Some("read_only"));
        assert!(
            owner
                .connection(false)
                .unwrap()
                .is_readonly("main")
                .unwrap()
        );
        drop(owner);
        assert_eq!(fs::read(&path).unwrap(), before);
    }
}

/// Nothing is opened or silently replaced for absent, reserved or non-database paths.
#[test]
fn refuse_before_sqlite_can_touch_the_source() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("maple.daymark");
    assert_eq!(Owner::open(&path).err(), Some("missing_file"));
    assert!(!path.exists());
    for name in ["file.sqlite", ".daymark-stage-temp.daymark"] {
        let target = dir.path().join(name);
        assert_eq!(Owner::create(&target).err(), Some("invalid_path"));
        assert!(!target.exists());
    }
    for (bytes, code) in [
        (&[][..], "empty_file"),
        (&[0_u8; 40][..], "corrupt"),
        (&[1_u8; 250][..], "unsupported_format"),
    ] {
        fs::write(&path, bytes).unwrap();
        assert_eq!(Owner::create(&path).err(), Some("already_exists"));
        refuses(&path, code);
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    let directory = dir.path().join("folder.daymark");
    fs::create_dir(&directory).unwrap();
    assert_eq!(Owner::open(&directory).err(), Some("invalid_path"));
}

/// Reject any interrupted set including a WAL or shared memory file, without cleanup.
#[test]
fn refuse_unexplained_sidecars_even_at_creation() {
    for suffix in ["-wal", "-shm", "-journal"] {
        let dir = tempdir().unwrap();
        let path = dir.path().join("a.daymark");
        let sidecar = dir.path().join(format!("a.daymark{suffix}"));
        fs::write(&sidecar, b"preserve").unwrap();
        assert_eq!(Owner::create(&path).err(), Some("interrupted"));
        assert!(!path.exists());
        drop(Owner::create(&dir.path().join("new.daymark")).unwrap());
        fs::rename(dir.path().join("new.daymark"), &path).unwrap();
        refuses(&path, "interrupted");
        assert_eq!(fs::read(&sidecar).unwrap(), b"preserve");
    }
}

/// A second logical collection stays empty. Both identities survive closing and renaming.
#[test]
fn separate_files_and_renamed_paths_keep_their_own_records() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Küste am Meer ☀.daymark");
    let new_path = dir.path().join("Moved 東京.daymark");
    let other_path = dir.path().join("other.daymark");
    let mut owner = Owner::create(&path).unwrap();
    let mut other = Owner::create(&other_path).unwrap();
    let (repository, history) = owner.identity();
    let ids = (repository.to_owned(), history.to_owned());
    assert_ne!(repository, history);
    assert_ne!(owner.identity(), other.identity());
    assert_eq!(owner.path(), path.canonicalize().unwrap());
    assert!(owner.writable());
    assert_eq!(owner.schema_version(), daymark_core::storage::LATEST as u32);
    insert_topic(owner.connection(true).unwrap(), "Unique");
    assert_eq!(topics(&mut other), 0);
    drop(owner);
    fs::rename(&path, &new_path).unwrap();
    let mut reopened = Owner::open(&new_path).unwrap();
    assert_eq!(reopened.identity(), (ids.0.as_str(), ids.1.as_str()));
    assert_eq!(topics(&mut reopened), 1);
    reopened.restrict().unwrap();
    assert_eq!(reopened.connection(true).err(), Some("read_only"));
    assert!(
        reopened
            .connection(false)
            .unwrap()
            .execute("DELETE FROM topic", [])
            .is_err()
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

/// Insert a generated identity directly to exercise persistence independently of meeting code.
fn insert_topic(db: &Connection, title: &str) {
    db.execute(
        "INSERT INTO topic(id,title) VALUES (?1,?2)",
        (uuid::Uuid::new_v4().to_string(), title),
    )
    .unwrap();
}

/// Count committed entries from the bound repository.
fn topics(owner: &mut Owner) -> i64 {
    owner
        .connection(false)
        .unwrap()
        .query_row("SELECT count(*) FROM topic", [], |row| row.get(0))
        .unwrap()
}

/// Child runs as an independent process, with no executable or native UI involved.
fn child(path: &Path, mode: &str) {
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "second_process", "--nocapture"])
        .env("DAYMARK_TEST_CHILD", mode)
        .env("DAYMARK_TEST_FILE", path)
        .output()
        .unwrap();
    assert_eq!(
        result.status.code(),
        Some(42),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

/// Simulate termination without dropping the connection, statements or file lease.
#[test]
fn second_process() {
    let Ok(mode) = std::env::var("DAYMARK_TEST_CHILD") else {
        return;
    };
    let path = std::path::PathBuf::from(std::env::var_os("DAYMARK_TEST_FILE").unwrap());
    if mode == "contender" {
        assert_eq!(Owner::open(&path).err(), Some("locked"));
    } else {
        let mut owner = Owner::create(&path).unwrap();
        let db = owner.connection(true).unwrap();
        insert_topic(db, "Committed");
        if mode == "dirty" {
            db.execute_batch("PRAGMA cache_size=1; BEGIN IMMEDIATE;")
                .unwrap();
            for _ in 0..64 {
                insert_topic(db, &"Uncommitted".repeat(200));
            }
        }
        std::process::exit(42);
    }
    std::process::exit(42);
}

/// Reopening after an abrupt exit returns the committed record and releases the OS lock.
#[test]
fn process_exit_releases_the_single_lease() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("single.daymark");
    child(&path, "committed");
    let alias = dir.path().join("alias.daymark");
    let mut owner = Owner::open(&path).unwrap();
    assert_eq!(topics(&mut owner), 1);
    fs::hard_link(&path, &alias).unwrap();
    assert_eq!(owner.connection(true).err(), Some("unsafe_path"));
    assert_eq!(owner.connection(false).err(), Some("unsafe_path"));
    child(&alias, "contender");
    assert_eq!(Owner::open(&path).err(), Some("locked"));
    assert_eq!(Owner::open(&alias).err(), Some("locked"));
    assert_eq!(owner.into_lock().err(), Some("unsafe_path"));
    refuses(&path, "unsafe_path");
    refuses(&alias, "unsafe_path");
    fs::remove_file(&alias).unwrap();
    let lease = Owner::open(&path).unwrap().into_lock().unwrap();
    assert_eq!(lease.path(), path.canonicalize().unwrap());
    assert!(lease.unique().unwrap());
    assert_eq!(Owner::open(&path).err(), Some("locked"));
}

/// Opening a second name must never bypass the original name's hot journal.
#[test]
fn hard_link_cannot_conceal_an_interrupted_save() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("source.daymark");
    let alias = dir.path().join("alias.daymark");
    let journal = dir.path().join("source.daymark-journal");
    child(&source, "dirty");
    let before = fs::read(&journal).unwrap();
    fs::hard_link(&source, &alias).unwrap();
    refuses(&alias, "unsafe_path");
    assert_eq!(Owner::preview(&alias).err(), Some("unsafe_path"));
    assert_eq!(daymark_core::recovery::preview(&alias), Err("unsafe_path"));
    refuses(&source, "interrupted");
    assert_eq!(fs::read(&journal).unwrap(), before);
}

/// A preview or detected copy cannot silently upgrade the user's repository.
#[test]
fn only_a_writable_legacy_source_can_be_upgraded_separately() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("legacy.daymark");
    initialize_v1(&mut Connection::open(&path).unwrap()).unwrap();
    assert!(!Owner::preview(&path).unwrap().can_upgrade());
    let mut owner = Owner::open(&path).unwrap();
    assert!(owner.can_upgrade());
    owner.restrict().unwrap();
    assert!(!owner.can_upgrade());
    drop(owner);
    let candidate = dir.path().join("candidate.daymark");
    fs::copy(&path, &candidate).unwrap();
    let mut db = Connection::open(&candidate).unwrap();
    use daymark_core::storage::{supports_writer, upgrade, verify};
    verify(&db).unwrap();
    assert!(supports_writer(&db).unwrap());
    upgrade(&mut db).unwrap();
    upgrade(&mut db).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM schema_history", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        daymark_core::storage::LATEST
    );
    db.execute_batch("UPDATE repository SET min_writer=6")
        .unwrap();
    assert_eq!(upgrade(&mut db), Err("read_only"));
    assert_eq!(Owner::open(&path).unwrap().schema_version(), 1);
}

/// File permissions prohibit a write even when schema negotiation would allow it.
#[test]
fn read_only_file_opens_without_write_authority() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("read.daymark");
    drop(Owner::create(&path).unwrap());
    let original = path.metadata().unwrap().permissions();
    let mut permissions = original.clone();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions).unwrap();
    let mode = Owner::open(&path).map(|owner| owner.writable());
    fs::set_permissions(&path, original).unwrap();
    assert_eq!(mode, Ok(false));
}

/// An unwritable containing folder precludes SQLite's temporary rollback journal.
#[cfg(unix)]
#[test]
fn read_only_parent_opens_without_write_authority() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempdir().unwrap();
    let path = dir.path().join("file.daymark");
    drop(Owner::create(&path).unwrap());
    let original = dir.path().metadata().unwrap().permissions();
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o500)).unwrap();
    let mode = Owner::open(&path).map(|owner| owner.writable());
    fs::set_permissions(dir.path(), original).unwrap();
    assert_eq!(mode, Ok(false));
}

/// File removal and same-name replacement cannot redirect an existing window to new data.
#[cfg(unix)]
#[test]
fn device_detach_or_replacement_invalidates_the_owner() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("disk.daymark");
    let mut owner = Owner::create(&path).unwrap();
    fs::rename(&path, dir.path().join("old.daymark")).unwrap();
    assert_eq!(owner.connection(true).err(), Some("identity_changed"));
    drop(Owner::create(&path).unwrap());
    assert_eq!(owner.connection(false).err(), Some("identity_changed"));
}

/// A logical identity change under the same OS handle cannot reuse the bound window.
#[test]
fn changed_identity_invalidates_a_live_owner() {
    let dir = tempdir().unwrap();
    let mut owner = Owner::create(&dir.path().join("id.daymark")).unwrap();
    owner
        .connection(true)
        .unwrap()
        .execute(
            "UPDATE repository SET repository_id=?1",
            [uuid::Uuid::new_v4().to_string()],
        )
        .unwrap();
    assert_eq!(owner.connection(false).err(), Some("identity_changed"));
}

/// Only a staged pair may be rolled back. The source pair survives byte-for-byte.
#[test]
fn recover_a_killed_transaction_in_a_new_file() {
    use daymark_core::storage::recover_copy;
    let dir = tempdir().unwrap();
    let source = dir.path().join("source.daymark");
    let journal = dir.path().join("source.daymark-journal");
    let target = dir.path().join("recovered.daymark");
    child(&source, "dirty");
    refuses(&source, "interrupted");
    let original = fs::read(&source).unwrap();
    let sidecar = fs::read(&journal).unwrap();
    recover_copy(&source, &target).unwrap();
    assert_eq!(topics(&mut Owner::open(&target).unwrap()), 1);
    assert_eq!(recover_copy(&source, &target), Err("already_exists"));
    assert_eq!(fs::read(&source).unwrap(), original);
    assert_eq!(fs::read(&journal).unwrap(), sidecar);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
}

/// Never publish an ambiguous journal, a clean file without its sidecar or an unrelated set.
#[test]
fn refusal_leaves_no_candidate() {
    use daymark_core::storage::recover_copy;
    let dir = tempdir().unwrap();
    let source = dir.path().join("source.daymark");
    let journal = dir.path().join("source.daymark-journal");
    let target = dir.path().join("recovered.daymark");
    drop(Owner::create(&source).unwrap());
    assert!(recover_copy(&source, &target).is_err());
    fs::write(&journal, [0_u8; 1024]).unwrap();
    assert!(recover_copy(&source, &target).is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    assert!(!target.exists());
}

/// Truncation after the SQLite signature must fail before a writer can touch the file.
#[test]
fn refused_truncated_file_keeps_its_bytes() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("truncated.daymark");
    drop(Owner::create(&path).unwrap());
    let length = path.metadata().unwrap().len();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(length / 2)
        .unwrap();
    refuses(&path, "corrupt");
}

/// An unrelated SQLite writer can hold a lock without creating a journal yet.
#[test]
fn sqlite_lock_also_blocks_a_second_writer() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("busy.daymark");
    drop(Owner::create(&path).unwrap());
    let other = Connection::open(&path).unwrap();
    for mode in ["BEGIN IMMEDIATE", "BEGIN EXCLUSIVE"] {
        other.execute_batch(mode).unwrap();
        refuses(&path, "locked");
        other.execute_batch("ROLLBACK").unwrap();
    }
}

/// A journal with damaged checksums or a super-journal reference is ambiguous.
#[test]
fn interrupted_set_with_damaged_journal_never_publishes() {
    use daymark_core::storage::recover_copy;
    let dir = tempdir().unwrap();
    let source = dir.path().join("source.daymark");
    let journal = dir.path().join("source.daymark-journal");
    let target = dir.path().join("candidate.daymark");
    child(&source, "dirty");
    let actual = fs::read(&journal).unwrap();
    let mut trailer = actual.clone();
    trailer.extend_from_slice(&actual[..8]);
    let mut invalid_size = actual.clone();
    invalid_size[24..28].fill(0);
    let mut checksum = actual.clone();
    checksum[12] ^= 1;
    for bytes in [trailer, invalid_size, checksum, vec![0; 7]] {
        fs::write(&journal, &bytes).unwrap();
        assert_eq!(recover_copy(&source, &target), Err("interrupted"));
        assert!(!target.exists());
        assert_eq!(fs::read(&journal).unwrap(), bytes);
    }
}

/// Platform leases must exclude other owners without blocking SQLite on the same file.
#[test]
fn repository_lease_coexists_with_sqlite_locking() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("lease.daymark");
    let mut owner = Owner::create(&path).unwrap();
    insert_topic(owner.connection(true).unwrap(), "First");
    assert_eq!(Owner::open(&path).err(), Some("locked"));
    insert_topic(owner.connection(true).unwrap(), "Second");
    drop(owner);
    let mut reopened = Owner::open(&path).unwrap();
    assert_eq!(topics(&mut reopened), 2);
    assert_eq!(Owner::preview(&path).err(), Some("locked"));
}
