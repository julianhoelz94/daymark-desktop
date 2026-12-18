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
    write(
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
    (
        meetings::execute(db, json!({"version":1,"kind":"read"})).unwrap(),
        bytes,
    )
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

/// An open reader keeps its old bytes while the approved name switches to a permanent file.
#[test]
fn protected_replacement_preserves_open_readers() {
    use std::io::Read;
    let dir = tempdir().unwrap();
    let path = dir.path().join("live.daymark");
    let source = dir.path().join("before.daymark-backup");
    let backup = dir.path().join("safety.daymark-backup");
    let mut owner = Owner::create(&path).unwrap();
    let db = owner.connection(true).unwrap();
    let snapshot = recovery::snapshot(db, &source).unwrap();
    write(db, 0, json!({"kind":"topic","title":"Later"}));
    let comparison = recovery::compare(db, &source, token(&snapshot)).unwrap();
    let before = fs::read(&path).unwrap();
    // Rust read handles permit delete sharing on Windows, just like the owner's physical lease.
    let mut reader = fs::File::open(&path).unwrap();
    let result = recovery::replace(
        owner,
        &source,
        token(&snapshot),
        token(&comparison["current"]),
        &backup,
    )
    .unwrap();
    let mut held = Vec::new();
    reader.read_to_end(&mut held).unwrap();
    assert_eq!(held, before);
    assert_ne!(fs::read(&path).unwrap(), before);
    assert_eq!(recovery::preview(&path).unwrap()["revision"], 0);
    assert_eq!(result["backup"]["revision"], 1);
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_TEMPORARY: u32 = 0x100;
        let flags = path.metadata().unwrap().file_attributes();
        assert_eq!(flags & FILE_ATTRIBUTE_TEMPORARY, 0);
    }
}

/// Build historical rows using the actual legacy definitions, without invoking a current writer.
fn legacy_records(db: &mut Connection) -> Value {
    let [
        topic,
        meeting,
        point,
        task,
        occurrence,
        reply,
        link,
        resource,
    ] = std::array::from_fn(|_| Uuid::new_v4().to_string());
    db.execute("INSERT INTO topic(id,title) VALUES(?,'Legacy')", [&topic])
        .unwrap();
    db.execute(
        "INSERT INTO meeting(id,topic_id,title) VALUES(?,?,'Meeting')",
        (&meeting, &topic),
    )
    .unwrap();
    db.execute(
        "INSERT INTO point(id,meeting_id,text) VALUES(?,?,'Point')",
        (&point, &meeting),
    )
    .unwrap();
    db.execute("INSERT INTO reply VALUES(?,?,'Reply')", (&reply, &point))
        .unwrap();
    db.execute(
        "INSERT INTO task(id,topic_id,title) VALUES(?,?,'Action')",
        (&task, &topic),
    )
    .unwrap();
    db.execute(
        "INSERT INTO occurrence VALUES(?,?,'todo','2041-03-01',NULL)",
        (&occurrence, &task),
    )
    .unwrap();
    db.execute(
        "INSERT INTO planned_day VALUES(?,'2041-02-28')",
        [occurrence],
    )
    .unwrap();
    db.execute(
        "INSERT INTO meeting_task VALUES(?,'action',?,?,?,?)",
        (link, meeting, point, reply, &task),
    )
    .unwrap();
    let bytes = Uuid::new_v4().as_bytes().to_vec();
    let hash = format!("{:x}", Sha256::digest(&bytes));
    db.execute(
        "INSERT INTO resource_blob VALUES(?1,?2,length(?2))",
        (&hash, &bytes),
    )
    .unwrap();
    db.execute(
        "INSERT INTO resource VALUES(?,?,'Legacy bytes',?)",
        (&resource, topic, hash),
    )
    .unwrap();
    db.execute("INSERT INTO task_resource VALUES(?,?)", (task, resource))
        .unwrap();
    let mut expected = meetings::execute(db, json!({"version":1,"kind":"read"})).unwrap();
    expected["topics"][0]["color"] = json!("#24766C");
    expected["topics"][0]["archived"] = json!(false);
    expected["meetings"][0]["day"] = Value::Null;
    expected["meetings"][0]["note"] = json!("");
    expected["meetings"][0]["decision"] = json!("");
    expected["points"][0]["awaitingReply"] = json!(false);
    expected["tasks"][0]["priority"] = json!(0);
    expected["tasks"][0]["focus"] = json!(false);
    expected["occurrences"][0]["status"] = json!("todo");
    expected["occurrences"][0]["originalKey"] = Value::Null;
    expected
}

#[test]
fn protected_upgrade_preserves_records_and_can_repeat_on_a_clean_profile() {
    for version in [1, 2, 3, 4] {
        repeat_upgrade(version);
    }
}

/// Verify each starting schema against the same fully resolved post-upgrade projection.
fn repeat_upgrade(version: i64) {
    let dir = tempdir().unwrap();
    let path = dir.path().join("legacy.daymark");
    let pin = dir.path().join("safety.daymark-backup");
    let separate = dir.path().join("transferred.daymark");
    let mut db = Connection::open(&path).unwrap();
    if version == 1 {
        storage::initialize_v1(&mut db).unwrap();
    } else if version == 2 {
        storage::initialize_v2(&mut db).unwrap();
    } else if version == 3 {
        storage::initialize_v3(&mut db).unwrap();
    } else {
        storage::initialize_v4(&mut db).unwrap();
    }
    let mut expected = legacy_records(&mut db);
    drop(db);
    let original = fs::read(&path).unwrap();
    let wrong = dir.path().join("wrong");
    assert_eq!(
        recovery::upgrade(Owner::open(&path).unwrap(), &wrong),
        Err("unsafe_path")
    );
    assert_eq!(fs::read(&path).unwrap(), original);
    let result = recovery::upgrade(Owner::open(&path).unwrap(), &pin).unwrap();
    assert_eq!(result["schemaVersion"], storage::LATEST);
    assert_eq!(result["backup"]["schemaVersion"], version);
    let upgraded = recovery::preview_records(&path, token(&result)).unwrap();
    let workflows = &upgraded["workflows"];
    assert_eq!(workflows["resources"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(workflows["timeline"]["events"], json!([]));
    expected["workflows"] = workflows.clone();
    assert_eq!(upgraded, expected);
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
    assert_eq!(steps, "1,2,3,4,5");
}
