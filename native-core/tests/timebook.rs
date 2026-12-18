//! Daily totals are independent of focus and reminder delivery.
use daymark_core::{Result, meetings::execute, storage::Owner};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::tempdir;
use uuid::Uuid;

/// Submit one versioned edit through the public envelope.
fn change(db: &mut Connection, revision: i64, edit: Value) -> Result<Value> {
    execute(
        db,
        json!({"version":1,"kind":"workflow","feature":"timebook","edit":edit,"mutationId":Uuid::new_v4().to_string(),"expectedRevision":revision}),
    )
}

#[test]
fn single_total_and_reminder_claim() {
    let folder = tempdir().unwrap();
    let mut owner = Owner::create(&folder.path().join("hours.daymark")).unwrap();
    let db = owner.connection(true).unwrap();
    let report = |minutes: Value| json!({"kind":"report","day":"2027-01-01","minutes":minutes});
    let notice = json!({"kind":"claim","day":"2027-01-01","mode":"morning"});
    for bad in [
        report(json!(-1)),
        report(json!(1441)),
        report(json!("2")),
        report(json!(12.5)),
        json!({"kind":"remind","mode":"instant"}),
        json!({"kind":"remind","mode":"morning","device":"spoof"}),
    ] {
        assert_eq!(change(db, 0, bad), Err("invalid_request"));
    }
    assert_eq!(
        change(
            db,
            0,
            json!({"kind":"report","day":"2027-02-29","minutes":0})
        ),
        Err("invalid_date")
    );
    assert_eq!(change(db, 0, notice.clone()), Err("out_of_scope"));
    change(db, 0, json!({"kind":"remind","mode":"morning"})).unwrap();
    let claimed = change(db, 1, notice.clone()).unwrap();
    assert_eq!(
        claimed["workflows"]["timebook"]["notices"],
        json!(["2027-01-01"])
    );
    assert_eq!(change(db, 2, notice), Err("out_of_scope"));
    let first = change(db, 2, report(json!(0))).unwrap();
    assert_eq!(
        first["workflows"]["timebook"]["hours"],
        json!({"2027-01-01":0})
    );
    assert_eq!(change(db, 2, report(json!(450))), Err("stale_revision"));
    let corrected = change(db, 3, report(json!(1440))).unwrap();
    assert_eq!(
        corrected["workflows"]["timebook"]["hours"],
        json!({"2027-01-01":1440})
    );
    let last = change(db, 4, json!({"kind":"remind","mode":"off"})).unwrap();
    assert_eq!(last["workflows"]["timebook"]["mode"], "off");
    daymark_core::storage::verify(db).unwrap();
}

#[test]
fn focus_requires_open_work_and_never_credits_hours() {
    let folder = tempdir().unwrap();
    let mut owner = Owner::create(&folder.path().join("focus.daymark")).unwrap();
    let db = owner.connection(true).unwrap();
    let [topic, task, occ] = std::array::from_fn(|_| Uuid::new_v4().to_string());
    db.execute("INSERT INTO topic(id,title) VALUES(?,'Topic')", [&topic])
        .unwrap();
    db.execute(
        "INSERT INTO task(id,topic_id,title) VALUES(?,?,'Plan')",
        [&task, &topic],
    )
    .unwrap();
    db.execute(
        "INSERT INTO occurrence(id,task_id) VALUES(?,?)",
        [&occ, &task],
    )
    .unwrap();
    let start = json!({"kind":"start","occurrenceId":occ});
    let first = change(db, 0, start.clone()).unwrap();
    assert_eq!(first["workflows"]["timebook"]["active"], occ);
    assert_eq!(change(db, 1, start.clone()), Err("out_of_scope"));
    let stop = json!({"kind":"stop","occurrenceId":occ});
    let second = change(db, 1, stop.clone()).unwrap();
    assert_eq!(second["workflows"]["timebook"]["recent"], json!([occ]));
    assert_eq!(change(db, 2, stop.clone()), Err("out_of_scope"));
    change(db, 2, start.clone()).unwrap();
    let stopped = change(db, 3, stop).unwrap();
    assert_eq!(stopped["workflows"]["timebook"]["hours"], json!({}));
    db.execute("UPDATE occurrence SET status='completed'", [])
        .unwrap();
    assert_eq!(change(db, 4, start), Err("out_of_scope"));
}
