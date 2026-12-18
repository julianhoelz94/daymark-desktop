//! Check authentic v4 journal rows and schema v5 trust boundaries in disposable repositories.
use daymark_core::{
    meetings,
    session::reconcile,
    storage::{self, Owner},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

/// Create a synthetic identifier matching real capture and target identities.
fn id() -> String {
    Uuid::new_v4().to_string()
}

/// The storage and native validation layers both reject malformed captures.
#[test]
fn inbox_checks_cover_identifiers_utf8_lengths_and_paired_links() {
    let dir = tempdir().unwrap();
    let mut repo = Owner::create(&dir.path().join("test.daymark")).unwrap();
    let db = repo.connection(true).unwrap();
    let versions: (i64, i64, i64) = db
        .query_row(
            "SELECT schema_version,min_reader,min_writer FROM repository",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(versions, (5, 5, 5));
    let capture = id();
    let target = id();
    db.execute(
        "INSERT INTO inbox VALUES(?1,?2,0,'meeting',?3,NULL,NULL)",
        (&capture, "ø".repeat(32768), &target),
    )
    .unwrap();
    assert_eq!(storage::verify(db), Ok(()));
    for body in ["", "  ", "a\0b", &"ø".repeat(32769)] {
        assert!(db.execute("UPDATE inbox SET body=?", [body]).is_err());
    }
    for invalid in [
        "origin_kind=NULL",
        "origin_id=NULL",
        "origin_kind='none'",
        "filed_id=origin_id",
        "filed_kind='task'",
        "filed_kind='none',filed_id=origin_id",
        "created_ms=-1",
        "created_ms=9007199254740992",
    ] {
        assert!(
            db.execute(&format!("UPDATE inbox SET {invalid}"), [])
                .is_err()
        );
    }
    db.execute(
        "UPDATE inbox SET body='Checked',filed_kind='resource',filed_id=?",
        [id()],
    )
    .unwrap();
    for invalid in [
        "id='broken'",
        "origin_id='bad'",
        "filed_id='wrong'",
        "body='\u{2003}'",
    ] {
        let tx = db.transaction().unwrap();
        tx.execute(&format!("UPDATE inbox SET {invalid}"), [])
            .unwrap();
        assert_eq!(storage::verify(&tx), Err("corrupt"));
        tx.rollback().unwrap();
    }
    // A deleted target does not invalidate an otherwise recoverable capture.
    assert_eq!(storage::verify(db), Ok(()));
}

/// An in-place upgrade keeps the connection's temporary v4 journal triggers alive.
#[test]
fn upgraded_connection_tracks_first_inbox_capture_and_undo() {
    let mut db = Connection::open_in_memory().unwrap();
    storage::initialize_v4(&mut db).unwrap();
    let old = meetings::execute(
        &mut db,
        json!({"version":1,"kind":"topic","title":"Studio","mutationId":id(),"expectedRevision":0}),
    )
    .unwrap();
    storage::upgrade(&mut db).unwrap();
    let capture = meetings::execute(
        &mut db,
        json!({"version":1,"kind":"workflow","feature":"inbox","mutationId":id(),"expectedRevision":1,
        "edit":{"kind":"capture","repositoryId":old["repositoryId"],"body":"First capture"}}),
    )
    .unwrap();
    let recorded: String = db
        .query_row(
            "SELECT latest->>'id' FROM timeline_delta WHERE revision=2 AND entity='inbox'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(capture["workflows"]["inbox"]["items"][0]["id"], recorded);
    let undone = meetings::execute(
        &mut db,
        json!({"version":1,"kind":"workflow","feature":"timeline","mutationId":id(),"expectedRevision":2,
        "edit":{"kind":"undo","revision":2}}),
    )
    .unwrap();
    assert_eq!(undone["workflows"]["inbox"]["items"], json!([]));
    assert_eq!(undone["topics"], old["topics"]);
}

/// Upgrade two branches with a real v4-only edit. Exercise legacy receipt of that edit
/// after upgrading, then ensure no Inbox changes or unknown tables can arrive as v4.
#[test]
fn upgraded_peer_reads_v4_journal_and_emits_only_v5() {
    let dir = tempdir().unwrap();
    let left = dir.path().join("peer-a.daymark");
    let right = dir.path().join("peer-b.daymark");
    let mut db = Connection::open(&left).unwrap();
    storage::initialize_v4(&mut db).unwrap();
    fs::copy(&left, &right).unwrap();
    meetings::execute(
        &mut db,
        json!({"version":1,"kind":"topic","title":"Studio","mutationId":id(),"expectedRevision":0}),
    )
    .unwrap();
    storage::upgrade(&mut db).unwrap();
    drop(db);
    let mut origin = Owner::open(&left).unwrap();
    let mut payload: Value =
        serde_json::from_slice(&reconcile::outbound(&mut origin).unwrap()).unwrap();
    assert_eq!(payload["schema"], 5);
    assert_eq!(payload["changes"][0]["rows"][0]["table"], "topic");
    payload["schema"] = json!(4);
    let legacy = serde_json::to_vec(&payload).unwrap();
    let mut old = Owner::open(&right).unwrap();
    assert_eq!(reconcile::outbound(&mut old), Err("sync_identity"));
    drop(old);
    storage::upgrade(&mut Connection::open(&right).unwrap()).unwrap();
    let mut receiver = Owner::open(&right).unwrap();
    for version in [3, 6] {
        let mut bad = payload.clone();
        bad["schema"] = json!(version);
        assert_eq!(
            reconcile::inbound(&mut receiver, &serde_json::to_vec(&bad).unwrap()),
            Err("sync_identity")
        );
    }
    for table in ["inbox", "planned_day", "unknown"] {
        let mut bad = payload.clone();
        bad["changes"][0]["rows"][0]["table"] = json!(table);
        assert_eq!(
            reconcile::inbound(&mut receiver, &serde_json::to_vec(&bad).unwrap()),
            Err("sync_identity")
        );
    }
    payload["changes"][0]["action"] = json!("inbox.capture");
    assert_eq!(
        reconcile::inbound(&mut receiver, &serde_json::to_vec(&payload).unwrap()),
        Err("sync_identity")
    );
    reconcile::inbound(&mut receiver, &legacy).unwrap();
    reconcile::inbound(&mut receiver, &legacy).unwrap();
    let relayed: Value =
        serde_json::from_slice(&reconcile::outbound(&mut receiver).unwrap()).unwrap();
    assert_eq!(relayed["schema"], 5);
    assert_eq!(relayed["order"], payload["order"]);
    let snapshot = meetings::execute(
        receiver.connection(false).unwrap(),
        json!({"version":1,"kind":"read"}),
    )
    .unwrap();
    assert_eq!(snapshot["topics"][0]["title"], "Studio");
    assert_eq!(snapshot["revision"], 1);
}
