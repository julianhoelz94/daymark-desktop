//! Single occurrence edits using only disposable synthetic repositories.

use daymark_core::{Result, meetings::execute, storage::Owner};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Send a new intent against the latest known revision.
fn write(db: &mut Connection, mut command: Value) -> Result<Value> {
    command["version"] = json!(1);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    command["expectedRevision"] =
        execute(db, json!({"version":1,"kind":"read"}))?["revision"].clone();
    execute(db, command)
}

/// An ordinary task with a second instance simulating a future series.
fn fixture() -> (TempDir, Owner, Value) {
    let dir = tempdir().unwrap();
    let mut repo = Owner::create(&dir.path().join("week.daymark")).unwrap();
    let db = repo.connection(true).unwrap();
    let topic = write(db, json!({"kind":"topic","title":"Studio"})).unwrap();
    let task=write(db,json!({"kind":"task","topicId":topic["topics"][0]["id"],"action":{"title":"A","planned":["2032-01-02","2032-01-05"],"due":"2032-01-07"}})).unwrap();
    let target =
        json!({"taskId":task["tasks"][0]["id"],"occurrenceId":task["occurrences"][0]["id"]});
    let next = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO occurrence(id,task_id,original_key) VALUES(?,?,'2032-01-03')",
        params![next, target["taskId"].as_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO planned_day(occurrence_id,day) VALUES(?,'2032-01-05')",
        [next],
    )
    .unwrap();
    (dir, repo, target)
}

/// Compose the exact nested shape shared with the desktop client.
fn edit(db: &mut Connection, target: &Value, field: &str, value: Value) -> Result<Value> {
    let mut command = target.clone();
    command["field"] = json!(field);
    command["value"] = value;
    write(db, json!({"kind":"week","edit":command}))
}

/// A merged move and its inverse leave unrelated plans and the deadline untouched.
#[test]
fn plans_and_deadlines_are_independent() {
    let (_dir, mut repo, target) = fixture();
    let db = repo.connection(true).unwrap();
    let moved=write(db,json!({"kind":"move","taskId":target["taskId"],"occurrenceId":target["occurrenceId"],"from":"2032-01-02","to":"2032-01-05"})).unwrap();
    assert_eq!(moved["occurrences"][0]["planned"], json!(["2032-01-05"]));
    let undo = edit(db, &target, "plan", json!("2032-01-02")).unwrap();
    assert_eq!(
        undo["occurrences"][0]["planned"],
        json!(["2032-01-02", "2032-01-05"])
    );
    assert_eq!(
        edit(db, &target, "plan", json!("2032-01-02")).unwrap(),
        undo
    );
    let leap = edit(db, &target, "plan", json!("2032-02-29")).unwrap();
    assert_eq!(leap["occurrences"][0]["due"], "2032-01-07");
    let shortened = edit(db, &target, "unplan", json!("2032-01-02")).unwrap();
    assert_eq!(
        shortened["occurrences"][0]["planned"],
        json!(["2032-01-05", "2032-02-29"])
    );
    let overlap = edit(db, &target, "deadline", json!("2032-02-29")).unwrap();
    assert_eq!(overlap["occurrences"][0]["due"], "2032-02-29");
    let cleared = edit(db, &target, "deadline", Value::Null).unwrap();
    assert!(cleared["occurrences"][0]["due"].is_null());
    assert_eq!(
        cleared["occurrences"][0]["planned"],
        shortened["occurrences"][0]["planned"]
    );
    assert_eq!(cleared["occurrences"][1], moved["occurrences"][1]);
    assert_eq!(edit(db, &target, "deadline", Value::Null).unwrap(), cleared);
}

/// Per-instance completion does not close the next occurrence.
#[test]
fn status_and_task_scope() {
    let (_dir, mut repo, target) = fixture();
    let db = repo.connection(true).unwrap();
    let changed = edit(db, &target, "status", json!("completed")).unwrap();
    assert_eq!(changed["occurrences"][0]["status"], "completed");
    assert_eq!(changed["occurrences"][1]["status"], "todo");
    assert_eq!(
        edit(db, &target, "priority", json!(3)).unwrap()["tasks"][0]["priority"],
        3
    );
    assert_eq!(
        edit(db, &target, "focus", json!(true)).unwrap()["tasks"][0]["focus"],
        true
    );
    let deleted = edit(db, &target, "delete", json!(true)).unwrap();
    assert_eq!(deleted["tasks"], json!([]));
    assert_eq!(deleted["occurrences"], json!([]));
    assert_eq!(
        edit(db, &target, "focus", json!(false)),
        Err("out_of_scope")
    );
}

/// Unknown fields, invalid dates and missing identities cannot change the revision.
#[test]
fn strict_edits() {
    let (_dir, mut repo, target) = fixture();
    let db = repo.connection(true).unwrap();
    for (field, bad) in [
        ("plan", json!("2031-02-29")),
        ("deadline", json!("0000-01-01")),
    ] {
        assert_eq!(edit(db, &target, field, bad), Err("invalid_date"));
    }
    for (field, bad) in [
        ("plan", Value::Null),
        ("deadline", json!(false)),
        ("status", json!("cancel")),
        ("priority", json!(4)),
        ("focus", json!(1)),
        ("delete", json!(false)),
        ("attach", json!("bad")),
        ("detach", json!(true)),
        ("unknown", json!(1)),
    ] {
        assert_eq!(edit(db, &target, field, bad), Err("invalid_request"));
    }
    let mut extra = target.clone();
    extra["path"] = json!("fake");
    assert_eq!(
        edit(db, &extra, "focus", json!(true)),
        Err("invalid_request")
    );
    assert_eq!(
        write(
            db,
            json!({"kind":"week","edit":{"taskId":target["taskId"],"occurrenceId":target["occurrenceId"],"field":"deadline"}})
        ),
        Err("invalid_request")
    );
    let mut wrong = target.clone();
    wrong["taskId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(edit(db, &wrong, "focus", json!(true)), Err("out_of_scope"));
    assert_eq!(
        execute(db, json!({"kind":"read","version":1})).unwrap()["revision"],
        2
    );
}

/// A bounded PNG stays in blob storage, out of the replay ledger.
#[test]
fn attachment_receipt_and_detach() {
    let (_dir, mut repo, target) = fixture();
    let db = repo.connection(true).unwrap();
    let pixel = json!(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    );
    let attached = edit(db, &target, "attach", pixel.clone()).unwrap();
    let hash = &attached["images"][0]["hash"];
    assert_eq!(hash.as_str().unwrap().len(), 64);
    let request: String = db
        .query_row(
            "SELECT request FROM mutation_receipt WHERE result_revision=3",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!request.contains(pixel.as_str().unwrap()));
    assert!(request.contains(hash.as_str().unwrap()));
    assert_eq!(edit(db, &target, "attach", pixel), Err("image_exists"));
    assert_eq!(
        edit(db, &target, "detach", json!("bad")),
        Err("out_of_scope")
    );
    assert_eq!(
        edit(db, &target, "detach", hash.clone()).unwrap()["images"],
        json!([])
    );
}
