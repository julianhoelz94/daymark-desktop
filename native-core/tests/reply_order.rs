//! Regressions for restoring the original position and identity of removed answers.

use daymark_core::{Result, meetings::execute, storage::Owner};
use serde_json::{Value, json};
use tempfile::tempdir;
use uuid::Uuid;

/// Submit a fresh user mutation against the last committed projection.
fn change(owner: &mut Owner, state: &Value, mut command: Value) -> Result<Value> {
    command["version"] = json!(1);
    command["expectedRevision"] = state["revision"].clone();
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    execute(owner.connection(true)?, command)
}

/// Request recovery of one specific deletion.
fn undo(revision: &Value) -> Value {
    json!({"kind":"workflow","feature":"timeline","edit":{"kind":"undo","revision":revision}})
}

/// A later reply added during retention must remain after both existing replies.
#[test]
fn restored_answers_keep_their_ids_and_order_across_restarts() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("Review.daymark");
    let mut owner = Owner::create(&path).unwrap();
    let start = change(
        &mut owner,
        &json!({"revision":0}),
        json!({"kind":"topic","title":Uuid::new_v4().to_string()}),
    )
    .unwrap();
    let first = change(
        &mut owner,
        &start,
        json!({"kind":"capture","topicId":start["topicIds"][0],"meeting":"Review",
        "point":{"text":"Any notes?","reply":"First"}}),
    )
    .unwrap();
    let meeting = &first["meetings"][0]["id"];
    let point = &first["points"][0]["id"];
    let id = &first["replies"][0]["id"];
    let answer = json!({"kind":"agenda","edit":{"kind":"reply","meetingId":meeting,"pointId":point,"text":"Second"}});
    let both = change(&mut owner, &first, answer.clone()).unwrap();
    let removal = json!({"kind":"agenda","edit":{"kind":"removeReply","meetingId":meeting,"pointId":point,"replyId":id}});
    let hidden = change(&mut owner, &both, removal.clone()).unwrap();
    assert_eq!(hidden["replies"], json!([both["replies"][1]]));
    assert_eq!(hidden["points"][0]["awaitingReply"], false);
    let mut edit = answer.clone();
    edit["edit"]["replyId"] = id.clone();
    let action =
        json!({"kind":"addAction","meetingId":meeting,"replyId":id,"action":{"title":"Action"}});
    for blocked in [edit, action, removal.clone()] {
        assert_eq!(change(&mut owner, &hidden, blocked), Err("out_of_scope"));
    }
    drop(owner);
    let mut owner = Owner::open(&path).unwrap();
    let mut third = answer;
    third["edit"]["text"] = json!("Third");
    let later = change(&mut owner, &hidden, third.clone()).unwrap();
    let restored = change(&mut owner, &later, undo(&hidden["revision"])).unwrap();
    let expected = json!([both["replies"][0], both["replies"][1], later["replies"][1]]);
    assert_eq!(restored["replies"], expected);
    drop(owner);
    let mut owner = Owner::open(&path).unwrap();
    let read = execute(
        owner.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap();
    assert_eq!(read["replies"], expected);
    // A real answer matching the scrub label still participates in history and undo.
    let mut literal = third;
    literal["edit"]["replyId"] = id.clone();
    literal["edit"]["text"] = json!("Removed");
    let corrected = change(&mut owner, &read, literal).unwrap();
    let hidden = change(&mut owner, &corrected, removal.clone()).unwrap();
    let visible = change(&mut owner, &hidden, undo(&hidden["revision"])).unwrap();
    assert_eq!(visible["replies"], corrected["replies"]);
    let deleted = change(&mut owner, &visible, removal).unwrap();
    let db = owner.connection(true).unwrap();
    let live: i64 = db
        .query_row(
            "SELECT count(*) FROM reply WHERE text='Removed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(live, 0);
    db.execute(
        "UPDATE recycle SET deleted_ms=1,expires_ms=2 WHERE kind='reply'",
        [],
    )
    .unwrap();
    assert_eq!(
        change(&mut owner, &deleted, undo(&deleted["revision"])),
        Err("timeline_conflict")
    );
    let retired = change(
        &mut owner,
        &deleted,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"retention","days":7}}),
    )
    .unwrap();
    assert_eq!(retired["workflows"]["timeline"]["bin"], json!([]));
    let db = owner.connection(false).unwrap();
    let remaining: i64 = db
        .query_row(
            "SELECT count(*) FROM reply WHERE id=?",
            [id.as_str().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(remaining, 0);
    daymark_core::storage::verify(db).unwrap();
}
