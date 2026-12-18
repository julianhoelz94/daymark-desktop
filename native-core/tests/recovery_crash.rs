//! Child processes deliberately skip destructors at SQLite write boundaries in disposable folders.

use daymark_core::{
    recovery,
    storage::{self, Owner},
};
use rusqlite::{
    Connection,
    trace::{TraceEvent, TraceEventCodes},
};
use std::{
    env, fs,
    path::Path,
    process::{self, Command},
};
use tempfile::tempdir;

/// A profile event occurs just after SQLite finishes the actual statement in the migration.
fn terminate_after(candidate: &Path, marker: String) {
    let mut db = Connection::open(candidate).unwrap();
    db.trace_v2(
        TraceEventCodes::SQLITE_TRACE_PROFILE,
        Some(move |event: TraceEvent<'_>| {
            if let TraceEvent::Profile(statement, _) = event {
                let sql = statement.sql().replace([' ', '"'], "").to_uppercase();
                if (marker == "COMMIT" && sql.trim().trim_end_matches(';') == "COMMIT")
                    || (marker != "COMMIT" && sql.contains(&marker))
                {
                    process::exit(73);
                }
            }
        }),
    )
    .unwrap();
    storage::upgrade(&mut db).unwrap();
    panic!("migration did not reach the requested interruption point");
}

/// Allow SQLite to recover only the disposable working file. Reopening must expose one full step.
fn check_interrupted(candidate: &Path, marker: &str) {
    let status = Command::new(env::current_exe().unwrap())
        .args(["--exact", "interrupt_each_migration_write"])
        .env("DAYMARK_TEST_INTERRUPT_AT", marker)
        .env("DAYMARK_TEST_STAGE", candidate)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(73), "missed {marker}");
    assert!(recovery::preview(candidate).is_err());
    let mut db = Connection::open(candidate).unwrap();
    storage::verify(&db).unwrap();
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        version,
        if marker == "COMMIT" {
            storage::LATEST
        } else {
            1
        }
    );
    storage::upgrade(&mut db).unwrap();
    storage::verify(&db).unwrap();
}

#[test]
fn interrupt_each_migration_write() {
    if let Ok(marker) = env::var("DAYMARK_TEST_INTERRUPT_AT") {
        terminate_after(
            Path::new(&env::var_os("DAYMARK_TEST_STAGE").unwrap()),
            marker,
        );
    }
    let dir = tempdir().unwrap();
    let path = dir.path().join("legacy.daymark");
    let protection = dir.path().join("pinned.daymark-backup");
    storage::initialize_v1(&mut Connection::open(&path).unwrap()).unwrap();
    let original = fs::read(&path).unwrap();
    let mut owner = Owner::open(&path).unwrap();
    let pinned = recovery::snapshot(owner.connection(false).unwrap(), &protection).unwrap();
    drop(owner);
    for marker in [
        "CREATEINDEX",
        "ALTERTABLEMEETING",
        "UPDATETOPIC",
        "CREATETABLETRIAL_BATCH",
        "CREATETABLEDAILY_HOURS",
        "CREATETABLETIMELINE_EVENT",
        "CREATETABLEINBOX",
        "CREATEINDEXINBOX_PENDING",
        "UPDATEREPOSITORYSETMIN_WRITER",
        "INSERTINTOSCHEMA_HISTORY",
        "PRAGMAUSER_VERSION=",
        "UPDATEREPOSITORY",
        "COMMIT",
    ] {
        let candidate = dir
            .path()
            .join(format!(".daymark-stage-{}.part", uuid::Uuid::new_v4()));
        fs::copy(&path, &candidate).unwrap();
        check_interrupted(&candidate, marker);
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(Owner::open(&path).unwrap().can_upgrade());
        assert_eq!(recovery::preview(&protection).unwrap(), pinned);
    }
}

/// Limit only the subprocess's writes. Simulate a full volume without filling a shared disk.
#[cfg(unix)]
#[test]
fn a_write_limit_never_publishes_a_partial_copy() {
    if let Some(path) = env::var_os("DAYMARK_TEST_WRITE_LIMIT") {
        let mut owner = Owner::open(Path::new(&path)).unwrap();
        let destination = Path::new(&path).with_extension("daymark-backup");
        let result = recovery::snapshot(owner.connection(false).unwrap(), &destination);
        assert!(matches!(
            result,
            Err("insufficient_space" | "backup_failed" | "recovery_io")
        ));
        return;
    }
    let dir = tempdir().unwrap();
    let path = dir.path().join("limited.daymark");
    let verified = dir.path().join("verified.daymark-backup");
    let mut owner = Owner::create(&path).unwrap();
    let report = recovery::snapshot(owner.connection(false).unwrap(), &verified).unwrap();
    drop(owner);
    let output = Command::new("/bin/sh")
        .args(["-c", r#"trap '' XFSZ && ulimit -f 1 && exec "$1" --exact a_write_limit_never_publishes_a_partial_copy"#, "test"])
        .arg(env::current_exe().unwrap())
        .env("DAYMARK_TEST_WRITE_LIMIT", &path)
        .env("LLVM_PROFILE_FILE","/dev/null")
        .output().unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(dir.path().read_dir().unwrap().count(), 2);
    assert_eq!(recovery::preview(&verified).unwrap(), report);
}
