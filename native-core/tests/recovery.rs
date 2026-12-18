//! Exercise #18 and #19 against actual closed files generated entirely from synthetic inputs.

use daymark_core::{
    meetings, recovery,
    storage::{self, Owner},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

/// Run the same normalized command path as the native host.
fn write(db: &mut Connection, revision: i64, mut request: Value) -> Value {
    request["version"] = json!(1);
    request["expectedRevision"] = json!(revision);
    request["mutationId"] = json!(Uuid::new_v4().to_string());
    meetings::execute(db, request).unwrap()
}

/// Two same-title actions, a reply, two planned days, a deadline and random binary bytes.
fn populate(db: &mut Connection) -> (Value, Vec<u8>) {
    let topics = write(db, 0, json!({"kind":"topic","title":"Synthetic"}));
    let action = json!({"title":"Repeat","planned":["2038-04-04","2038-04-09"],"due":"2038-04-13"});
    write(
        db,
        1,
        json!({
            "kind":"capture","topicId":topics["topicIds"][0],"meeting":"Offline",
            "point":{"text":"Sample","reply":"Reply"},"action":action
        }),
    );
    let result = write(
        db,
        2,
        json!({"kind":"task","topicId":topics["topicIds"][0],"action":action}),
    );
    let bytes = Uuid::new_v4().as_bytes().to_vec();
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let resource = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO resource_blob VALUES(?1,?2,length(?2))",
        (&hash, &bytes),
    )
    .unwrap();
    db.execute(
        "INSERT INTO resource SELECT ?1,id,'Synthetic',?2 FROM topic",
        (&resource, hash),
    )
    .unwrap();
    db.execute(
        "INSERT INTO task_resource SELECT id,? FROM task",
        [resource],
    )
    .unwrap();
    (result, bytes)
}

/// Tokens are host-held values, never derived from a title or revision number.
fn token(value: &Value) -> &str {
    value["token"].as_str().unwrap()
}

#[test]
fn independent_copy_preserves_logical_work_and_detaches_retry_authority_after_restart() {
    let dir = tempdir().unwrap();
    let original = dir.path().join("before.daymark");
    let backup = dir.path().join("before.daymark-backup");
    let separate = dir.path().join("copy.daymark");
    let mut owner = Owner::create(&original).unwrap();
    let db = owner.connection(true).unwrap();
    let (mut expected, bytes) = populate(db);
    let source = recovery::snapshot(db, &backup).unwrap();
    assert_eq!(source["revision"], 3);
    assert_eq!(source["counts"]["task"], 2);
    assert_eq!(source["counts"]["planned_day"], 4);
    assert_eq!(source["counts"]["change_record"], 3);
    assert!(source["snapshotTime"].is_u64());
    assert_eq!(recovery::preview(&backup).unwrap(), source);
    let content = fs::read(&backup).unwrap();
    assert_eq!(
        recovery::preview_records(&backup, token(&source)).unwrap(),
        expected
    );
    let cloned = recovery::independent_copy(&backup, token(&source), &separate).unwrap();
    assert_ne!(cloned["repositoryId"], source["repositoryId"]);
    assert_ne!(cloned["historyId"], source["historyId"]);
    assert_eq!(cloned["counts"]["mutation_receipt"], 0);
    assert_eq!(cloned["counts"]["change_record"], 3);
    expected["repositoryId"] = cloned["repositoryId"].clone();
    assert_eq!(
        recovery::preview_records(&separate, token(&cloned)).unwrap(),
        expected
    );
    let mut reopened = Owner::open(&separate).unwrap();
    let copy = reopened.connection(true).unwrap();
    let actual: Vec<u8> = copy.query_row(
        "SELECT bytes FROM task_resource JOIN resource ON resource_id=id JOIN resource_blob USING(hash)",
        [], |row| row.get(0)).unwrap();
    assert_eq!(actual, bytes);
    let history: String = copy
        .query_row("SELECT DISTINCT history_id FROM change_record", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(history, cloned["historyId"]);
    assert_eq!(fs::read(&backup).unwrap(), content);
    assert_eq!(
        recovery::independent_copy(&backup, token(&source), &original),
        Err("destination_exists")
    );
}

#[test]
fn compared_revision_cannot_be_substituted_and_current_changes_are_protected() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("target.daymark");
    let backup = dir.path().join("earlier.daymark-backup");
    let pin = dir.path().join("later.daymark-backup");
    let mut owner = Owner::create(&path).unwrap();
    let db = owner.connection(true).unwrap();
    let (initial, _) = populate(db);
    let earlier = recovery::snapshot(db, &backup).unwrap();
    let stale = recovery::compare(db, &backup, token(&earlier)).unwrap();
    assert_eq!(stale["differences"], json!([]));
    let later = write(
        db,
        3,
        json!({
            "kind":"move","taskId":initial["tasks"][0]["id"],
            "occurrenceId":initial["occurrences"][0]["id"],
            "from":"2038-04-04","to":"2038-04-05"
        }),
    );
    let original = fs::read(&path).unwrap();
    let source_bytes = fs::read(&backup).unwrap();
    let report = recovery::compare(db, &backup, token(&earlier)).unwrap();
    assert!(report["differences"].as_array().unwrap().contains(&json!({
        "table":"planned_day", "added":1, "removed":1, "changed":0
    })));
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(fs::read(&backup).unwrap(), source_bytes);
    let stale_token = token(&stale["current"]);
    let expected = token(&report["current"]);
    assert_eq!(
        recovery::replace(owner, &backup, token(&earlier), stale_token, &pin),
        Err("target_changed")
    );
    assert!(!pin.exists());
    let owner = Owner::open(&path).unwrap();
    assert_eq!(
        recovery::replace(owner, &backup, token(&earlier), expected, &backup),
        Err("destination_exists")
    );
    assert_eq!(fs::read(&path).unwrap(), original);
    let owner = Owner::open(&path).unwrap();
    let restored = recovery::replace(owner, &backup, token(&earlier), expected, &pin).unwrap();
    assert_eq!(
        recovery::preview_records(&path, token(&restored)).unwrap(),
        initial
    );
    assert_eq!(
        recovery::preview_records(&pin, token(&restored["backup"])).unwrap(),
        later
    );
    assert_eq!(fs::read(&backup).unwrap(), source_bytes);
    let digest_record: Value =
        serde_json::from_slice(&fs::read(pin.with_added_extension("recovery.json")).unwrap())
            .unwrap();
    assert_eq!(
        digest_record["before"],
        format!("{:x}", Sha256::digest(original))
    );
    assert_eq!(digest_record["after"], token(&restored));
    assert_eq!(
        digest_record["backup"],
        format!("{:x}", Sha256::digest(fs::read(&pin).unwrap()))
    );
}

#[test]
fn protected_upgrade_preserves_records_and_can_repeat_on_a_clean_profile() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("legacy.daymark");
    let pin = dir.path().join("safety.daymark-backup");
    let separate = dir.path().join("transferred.daymark");
    let mut db = Connection::open(&path).unwrap();
    storage::initialize_v1(&mut db).unwrap();
    let (mut expected, _) = populate(&mut db);
    drop(db);
    let original = fs::read(&path).unwrap();
    let wrong = dir.path().join("wrong");
    assert_eq!(
        recovery::upgrade(Owner::open(&path).unwrap(), &wrong),
        Err("unsafe_path")
    );
    assert_eq!(fs::read(&path).unwrap(), original);
    let result = recovery::upgrade(Owner::open(&path).unwrap(), &pin).unwrap();
    assert_eq!(result["schemaVersion"], 2);
    assert_eq!(result["backup"]["schemaVersion"], 1);
    assert_eq!(
        recovery::preview_records(&path, token(&result)).unwrap(),
        expected
    );
    let after = fs::read(&path).unwrap();
    assert_eq!(
        recovery::upgrade(Owner::open(&path).unwrap(), &pin),
        Err("upgrade_unavailable")
    );
    assert_eq!(fs::read(&path).unwrap(), after);
    let pinned = recovery::preview(&pin).unwrap();
    let independent = recovery::independent_copy(&pin, token(&pinned), &separate).unwrap();
    expected["repositoryId"] = independent["repositoryId"].clone();
    let next = dir.path().join("second.daymark-backup");
    let migrated = recovery::upgrade(Owner::open(&separate).unwrap(), &next).unwrap();
    assert_eq!(
        recovery::preview_records(&separate, token(&migrated)).unwrap(),
        expected
    );
    let mut db = Connection::open(&separate).unwrap();
    storage::upgrade(&mut db).unwrap();
    let steps: String = db
        .query_row(
            "SELECT group_concat(version,',') FROM schema_history",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(steps, "1,2");
}
