//! Atomic plan moves, precise source removal and their history on a disposable repository.

use daymark_core::{Result, meetings::execute, storage::Owner};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Last Monday in a synthetic December.
const MON: &str = "2026-12-28";
/// Next day in that same week.
const TUE: &str = "2026-12-29";
/// Separate deadline, sometimes also a plan.
const WED: &str = "2026-12-30";
/// Following January.
const FRI: &str = "2027-01-01";

/// Read committed state without mutating receipts.
fn read(db: &mut Connection) -> Value {
    execute(db, json!({"kind":"read","version":1})).unwrap()
}

/// Capture a reusable mutation envelope.
fn envelope(revision: &Value, mut body: Value) -> Value {
    body["version"] = json!(1);
    body["expectedRevision"] = revision.clone();
    body["mutationId"] = json!(Uuid::new_v4().to_string());
    body
}

/// Apply one change against the latest known revision.
fn apply(db: &mut Connection, body: Value) -> Value {
    let head = read(db);
    execute(db, envelope(&head["revision"], body)).unwrap()
}

/// Nest the edit under the public workflow dispatch.
fn planner(edit: Value) -> Value {
    json!({"kind":"workflow","feature":"planner","edit":edit})
}

/// Group all sources into one revision.
fn batch(moves: Value) -> Value {
    planner(json!({"kind":"move","destinations":moves}))
}

/// Use real task and occurrence IDs, never the duplicate display title.
fn shift(row: &Value, from: &str, to: &str) -> Value {
    json!({"taskId":row["taskId"],"occurrenceId":row["id"],"from":from,"to":to})
}

/// Create a disposable repository containing one task and an independent deadline.
fn fixture(days: &[&str]) -> (TempDir, Owner) {
    let dir = tempdir().unwrap();
    let mut repo = Owner::create(&dir.path().join("plans.daymark")).unwrap();
    let db = repo.connection(true).unwrap();
    let topic = apply(db, json!({"kind":"topic","title":"Studio"}));
    apply(
        db,
        json!({"kind":"task","topicId":topic["topics"][0]["id"],
        "action":{"title":"Bind","planned":days,"due":WED}}),
    );
    (dir, repo)
}

/// One history command reverses a whole group, including collisions.
fn undo(db: &mut Connection, revision: &Value) -> Result<Value> {
    let head = read(db);
    execute(
        db,
        envelope(
            &head["revision"],
            json!({"kind":"workflow","feature":"timeline",
        "edit":{"kind":"undo","revision":revision}}),
        ),
    )
}

/// A5. Treat a plan as a set. Delete all selected sources before inserting destinations.
#[test]
fn collision_cases_and_exact_undo() {
    for (before, selected, expected) in [
        (vec![MON, WED, FRI], vec![(MON, WED)], vec![WED, FRI]),
        (vec![MON, TUE], vec![(MON, WED), (TUE, WED)], vec![WED]),
        (vec![MON, TUE], vec![(MON, TUE), (TUE, WED)], vec![TUE, WED]),
        (vec![MON], vec![(MON, WED)], vec![WED]),
    ] {
        let (_dir, mut repo) = fixture(&before);
        let db = repo.connection(true).unwrap();
        let original = read(db);
        let row = &original["occurrences"][0];
        let shifts: Vec<_> = selected
            .iter()
            .map(|(from, to)| shift(row, from, to))
            .collect();
        let cmd = envelope(&original["revision"], batch(json!(shifts)));
        let moved = execute(db, cmd.clone()).unwrap();
        assert_eq!(moved["revision"], 3);
        assert_eq!(moved["occurrences"][0]["planned"], json!(expected));
        assert_eq!(moved["occurrences"][0]["due"], WED);
        assert_eq!(execute(db, cmd).unwrap(), moved);
        let restored = undo(db, &moved["revision"]).unwrap();
        assert_eq!(restored["occurrences"], original["occurrences"]);
    }
}

/// Distinct occurrences with identical task IDs stay separate after moving onto the same day.
#[test]
fn recurring_occurrences_retain_original_key_status_and_due() {
    let (_dir, mut repo) = fixture(&[MON]);
    let db = repo.connection(true).unwrap();
    let task = read(db)["tasks"][0]["id"].as_str().unwrap().to_owned();
    let next = Uuid::new_v4().to_string();
    db.execute("UPDATE occurrence SET original_key=?", [MON])
        .unwrap();
    db.execute(
        "INSERT INTO occurrence(id,task_id,original_key,status) VALUES(?,?,?,'waiting')",
        params![next, task, TUE],
    )
    .unwrap();
    db.execute(
        "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)",
        [next.as_str(), TUE],
    )
    .unwrap();
    let original = read(db);
    let rows = &original["occurrences"];
    let result = apply(
        db,
        batch(json!([
            shift(&rows[0], MON, FRI),
            shift(&rows[1], TUE, FRI)
        ])),
    );
    let mut expected = rows.clone();
    expected[0]["planned"] = json!([FRI]);
    expected[1]["planned"] = json!([FRI]);
    assert_eq!(result["occurrences"], expected);
    apply(
        db,
        json!({"kind":"week","edit":{"taskId":task,"occurrenceId":rows[0]["id"],"field":"status","value":"completed"}}),
    );
    assert_eq!(undo(db, &result["revision"]), Err("timeline_conflict"));
    assert_eq!(read(db)["occurrences"][1], expected[1]);
}

/// Reject the entire selection on malformed input, scope mismatch, stale selection or missing plan.
#[test]
fn reject_invalid_group_atomically() {
    let (_dir, mut repo) = fixture(&[MON, TUE]);
    let db = repo.connection(true).unwrap();
    let original = read(db);
    let row = &original["occurrences"][0];
    let first = shift(row, MON, FRI);
    let mut wrong = shift(row, TUE, FRI);
    wrong["taskId"] = json!(Uuid::new_v4().to_string());
    for (moves, error) in [
        (json!([]), "invalid_request"),
        (json!([first, first]), "invalid_request"),
        (json!([first, wrong]), "out_of_scope"),
        (json!([first, shift(row, WED, FRI)]), "missing_plan"),
        (
            json!([first, shift(row, TUE, "2027-02-29")]),
            "invalid_date",
        ),
        (json!([{"path":"ignored"}]), "invalid_request"),
        (json!(vec![first.clone(); 501]), "invalid_request"),
    ] {
        let cmd = envelope(&original["revision"], batch(moves));
        assert_eq!(execute(db, cmd), Err(error));
        assert_eq!(read(db)["occurrences"], original["occurrences"]);
    }
    let unchanged = apply(
        db,
        batch(json!([shift(row, MON, TUE), shift(row, TUE, MON)])),
    );
    assert_eq!(unchanged["revision"], original["revision"]);
    let cmd = envelope(&json!(1), batch(json!([first])));
    assert_eq!(execute(db, cmd), Err("stale_revision"));
    db.execute_batch("CREATE TEMP TRIGGER fail_plan BEFORE INSERT ON planned_day BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
    let cmd = envelope(&original["revision"], batch(json!([first])));
    assert!(execute(db, cmd).is_err());
    assert_eq!(read(db)["occurrences"], original["occurrences"]);
}

/// An exact unlink never infers another meeting, point, reply or task from equal titles.
#[test]
fn dated_origin_and_independent_agenda() {
    let (_dir, mut repo) = fixture(&[MON]);
    let db = repo.connection(true).unwrap();
    let initial = read(db);
    assert_eq!(initial["links"], json!([]));
    let topic = &initial["topics"][0]["id"];
    let source = apply(
        db,
        json!({"kind":"capture","topicId":topic,"meeting":"Review",
      "point":{"text":"Paper","reply":"Same"},"action":{"title":"Bind","planned":[FRI]}}),
    );
    let task = &source["tasks"][1]["id"];
    let second = apply(
        db,
        json!({"kind":"capture","topicId":topic,"meeting":"Review",
      "point":{"text":"Paper","reply":"Same","agendaTaskId":task}}),
    );
    let link = &second["links"][1];
    let wrong = planner(
        json!({"kind":"unlink","relation":"agenda","meetingId":source["meetings"][0]["id"],
          "pointId":link["pointId"],"replyId":null,"taskId":task}),
    );
    assert_eq!(
        execute(db, envelope(&second["revision"], wrong)),
        Err("out_of_scope")
    );
    let cmd = envelope(
        &second["revision"],
        planner(json!({"kind":"unlink","relation":"agenda",
        "meetingId":link["meetingId"],"pointId":link["pointId"],"replyId":null,"taskId":task})),
    );
    let removed = execute(db, cmd.clone()).unwrap();
    assert_eq!(removed["links"], source["links"]);
    assert_eq!(execute(db, cmd).unwrap(), removed);
    for field in ["tasks", "replies", "meetings", "occurrences", "points"] {
        assert_eq!(removed[field], second[field]);
    }
    let origin = &source["links"][0];
    let after = apply(
        db,
        planner(json!({"kind":"unlink","relation":"action",
        "meetingId":origin["meetingId"],"pointId":origin["pointId"],"replyId":origin["replyId"],"taskId":task})),
    );
    assert_eq!(after["links"], json!([]));
    assert_eq!(after["occurrences"], source["occurrences"]);
}

/// Live links use current meeting details. Trash temporarily hides exactly that meeting's references.
#[test]
fn same_title_references_survive_date_edit_trash_and_restore() {
    let (_dir, mut repo) = fixture(&[MON]);
    let db = repo.connection(true).unwrap();
    let topic = read(db)["topics"][0]["id"].clone();
    let source = apply(
        db,
        json!({"kind":"capture","topicId":topic,"meeting":"Review",
          "point":{"text":"Paper","reply":"Same"},"action":{"title":"Bind","planned":[FRI]}}),
    );
    let origin = &source["links"][0];
    let task = &origin["taskId"];
    let mut before = source.clone();
    for date in [MON, TUE] {
        let state = apply(
            db,
            json!({"kind":"capture","topicId":topic,"meeting":"Review",
           "point":{"text":"Paper","agendaTaskId":task}}),
        );
        let meeting = &state["meetings"].as_array().unwrap().last().unwrap()["id"];
        before = apply(
            db,
            json!({"kind":"workflow","feature":"sessionbook","edit":{
          "kind":"reschedule","meetingId":meeting,"day":date}}),
        );
    }
    assert_eq!(before["links"].as_array().unwrap().len(), 3);
    let renamed = apply(
        db,
        json!({"kind":"rename","meetingId":origin["meetingId"],"title":"Press review"}),
    );
    assert_eq!(renamed["links"], before["links"]);
    assert_eq!(renamed["meetings"][1]["day"], MON);
    assert_eq!(renamed["meetings"][2]["day"], TUE);
    let hidden = apply(
        db,
        json!({"kind":"workflow","feature":"timeline","edit":{
       "kind":"deleteMeeting","meetingId":origin["meetingId"]}}),
    );
    assert_eq!(
        hidden["links"],
        json!([before["links"][1], before["links"][2]])
    );
    let unlink = planner(json!({"kind":"unlink","relation":"action","taskId":task,
       "meetingId":origin["meetingId"],"pointId":origin["pointId"],"replyId":origin["replyId"]}));
    assert_eq!(
        execute(db, envelope(&hidden["revision"], unlink)),
        Err("out_of_scope")
    );
    let restored = undo(db, &hidden["revision"]).unwrap();
    assert_eq!(restored["links"], before["links"]);
    assert_eq!(restored["occurrences"], source["occurrences"]);
}

/// Untrusted requests cannot mutate retired plans or use unknown operations.
#[test]
fn reject_skipped_occurrence_and_unknown_edits() {
    let (_dir, mut repo) = fixture(&[MON]);
    let db = repo.connection(true).unwrap();
    let saved = read(db);
    let row = &saved["occurrences"][0];
    db.execute(
        "INSERT INTO occurrence_skip VALUES(?)",
        [row["id"].as_str().unwrap()],
    )
    .unwrap();
    let revision = &saved["revision"];
    let edit = batch(json!([shift(row, MON, TUE)]));
    assert_eq!(execute(db, envelope(revision, edit)), Err("out_of_scope"));
    for body in [
        json!({"kind":"overwrite"}),
        json!({"kind":"unlink","relation":"action","taskId":row["taskId"]}),
        json!({"kind":"unlink","relation":"other","taskId":row["taskId"],
            "meetingId":row["id"],"pointId":null,"replyId":null}),
    ] {
        assert_eq!(
            execute(db, envelope(revision, planner(body))),
            Err("invalid_request")
        );
    }
    let remaining: String = db
        .query_row("SELECT day FROM planned_day", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining, MON);
}
