//! An upgraded image has to support a real first read before it replaces a usable repository.

use daymark_core::{
    meetings,
    session::{Choice, Sessions},
    storage,
};
use rusqlite::Connection;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

/// Create a version-three library with independent logical items sharing one verified payload.
fn legacy(db: &mut Connection, count: usize) {
    storage::initialize_v3(db).unwrap();
    let tx = db.transaction().unwrap();
    let topic = Uuid::new_v4().to_string();
    tx.execute("INSERT INTO topic(id,title) VALUES(?,'Archive')", [&topic])
        .unwrap();
    let hash = format!("{:x}", Sha256::digest(b"sample"));
    tx.execute(
        "INSERT INTO resource_blob VALUES(?1,?2,length(?2))",
        (&hash, b"sample"),
    )
    .unwrap();
    {
        let mut insert = tx
            .prepare("INSERT INTO resource VALUES(?,?,'Sample',?)")
            .unwrap();
        for _ in 0..count {
            insert
                .execute((Uuid::new_v4().to_string(), &topic, &hash))
                .unwrap();
        }
    }
    tx.commit().unwrap();
}

/// Reproduce the failed upgrade at the actual session boundary. The original owner must survive.
#[test]
fn oversized_library_stays_readable_after_declined_upgrade_and_restart() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("archive.daymark");
    legacy(&mut Connection::open(&path).unwrap(), 10_001);
    let bytes = fs::read(&path).unwrap();
    let mut host = Sessions::default();
    let open = json!({"kind":"open"});
    let original = host
        .dispatch("A", open.clone(), Choice::File(&path))
        .unwrap();
    assert_eq!(original["schemaVersion"], 3);
    assert_eq!(original["canUpgrade"], true);
    let result = host.dispatch("A", json!({"kind":"upgrade"}), Choice::Confirmed);
    assert_eq!(result, Err("upgrade_read_failed"));
    assert!(fs::read(&path).unwrap() == bytes);
    assert_eq!(
        host.dispatch("A", json!({"kind":"current"}), Choice::None)
            .unwrap(),
        original
    );
    drop(host);
    let mut fresh = Sessions::default();
    assert_eq!(
        fresh.dispatch("B", open, Choice::File(&path)).unwrap(),
        original
    );
}

/// Exercise both exact limits and one extra reference using the staged read without repeated copies.
#[test]
fn projected_library_limits_count_items_and_links_independently() {
    let mut db = Connection::open_in_memory().unwrap();
    legacy(&mut db, 10_000);
    let tx = db.transaction().unwrap();
    let mut last = String::new();
    for index in 0..6 {
        last = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO task(id,topic_id,title) SELECT ?,id,'Action' FROM topic",
            [&last],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO occurrence(id,task_id) VALUES(?,?)",
            (Uuid::new_v4().to_string(), &last),
        )
        .unwrap();
        if index < 5 {
            tx.execute(
                "INSERT INTO task_resource SELECT ?,id FROM resource",
                [&last],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();
    storage::upgrade(&mut db).unwrap();
    let read = json!({"version":1,"kind":"read"});
    let data = meetings::execute(&mut db, read.clone()).unwrap();
    let library = &data["workflows"]["resources"];
    assert_eq!(library["items"].as_array().unwrap().len(), 10_000);
    assert_eq!(library["links"].as_array().unwrap().len(), 50_000);
    drop(data);
    db.execute(
        "INSERT INTO task_resource SELECT ?,id FROM resource LIMIT 1",
        [last],
    )
    .unwrap();
    assert!(matches!(
        meetings::execute(&mut db, read),
        Err("invalid_request")
    ));
}
