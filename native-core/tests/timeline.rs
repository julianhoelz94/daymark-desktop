//! Exercise durable history on disposable SQLite owners through the actual mutation boundary.

use daymark_core::{Result, meetings::execute, storage::Owner};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Generated single transparent pixel, shared by two unrelated task references.
const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/// Exact IDs for a generated meeting, independent of title or row order.
struct Studio {
    /// Owner released before removing its private directory.
    owner: Owner,
    /// Synthetic data lifetime.
    _dir: TempDir,
    /// Last acknowledged version.
    state: Value,
    /// Saved meeting ID.
    meeting: Value,
    /// Saved point ID.
    point: Value,
    /// Saved response ID.
    reply: Value,
}

impl Studio {
    /// A synthetic topic and meeting with one answer at revision two.
    fn new() -> Self {
        let dir = tempdir().unwrap();
        let owner = Owner::create(&dir.path().join("History.daymark")).unwrap();
        let mut s = Self {
            owner,
            _dir: dir,
            state: json!({"revision":0}),
            meeting: Value::Null,
            point: Value::Null,
            reply: Value::Null,
        };
        s.send(json!({"kind":"topic","title":Uuid::new_v4().to_string()}))
            .unwrap();
        s.capture();
        s.meeting = s.state["meetings"][0]["id"].clone();
        s.point = s.state["points"][0]["id"].clone();
        s.reply = s.state["replies"][0]["id"].clone();
        s
    }

    /// Keep a deliberate duplicate display title.
    fn capture(&mut self) {
        self.send(
            json!({"kind":"capture","topicId":self.state["topicIds"][0],"meeting":"Review",
            "point":{"text":"Which sample?","reply":"Original"}}),
        )
        .unwrap();
    }

    /// A fresh command through the exact user-facing write path.
    fn send(&mut self, mut input: Value) -> Result<()> {
        input["version"] = json!(1);
        input["expectedRevision"] = self.state["revision"].clone();
        input["mutationId"] = json!(Uuid::new_v4().to_string());
        self.state = execute(self.owner.connection(true)?, input)?;
        Ok(())
    }

    /// Send only the review decision. No prior row content is caller-supplied.
    fn edit(&mut self, edit: Value) -> Result<()> {
        self.send(json!({"kind":"workflow","feature":"timeline","edit":edit}))
    }

    /// Read a specific version outside the snapshot.
    fn inspect(&mut self, query: Value) -> Result<Value> {
        execute(
            self.owner.connection(false)?,
            json!({"kind":"timelineReview","version":1,
            "expectedRevision":self.state["revision"],"query":query}),
        )
    }

    /// Current history page.
    fn timeline(&self) -> &Value {
        &self.state["workflows"]["timeline"]
    }

    /// Select a committed action for checked reversal.
    fn undo(&mut self, revision: i64) -> Result<()> {
        self.edit(json!({"kind":"undo","revision":revision}))
    }

    /// Create an action, two days, a linked origin and one image as an atomic group.
    fn link(&mut self) {
        self.send(json!({"kind":"addAction","meetingId":self.meeting,"replyId":self.reply,
            "action":{"title":"Make sample","planned":["2032-01-05","2032-01-07"],"due":"2032-01-12"},
            "imagePng":PNG})).unwrap();
    }

    /// Change one field of a task with its own stable occurrence.
    fn task(&mut self, field: &str, value: Value) {
        self.send(
            json!({"kind":"week","edit":{"taskId":self.state["tasks"][0]["id"],
            "occurrenceId":self.state["occurrences"][0]["id"],"field":field,"value":value}}),
        )
        .unwrap();
    }

    /// One checkpoint while correcting an answer.
    fn correct(&mut self, body: &str) {
        self.send(
            json!({"kind":"agenda","edit":{"kind":"reply","meetingId":self.meeting,
            "pointId":self.point,"replyId":self.reply,"text":body}}),
        )
        .unwrap();
    }

    /// Move only this meeting to the recycle bin.
    fn remove(&mut self) {
        self.edit(json!({"kind":"deleteMeeting","meetingId":self.meeting}))
            .unwrap();
    }
}

/// A checked restore after later edits cannot silently replace new wording.
#[test]
fn same_title_completed_correction_and_stale_review() {
    let mut s = Studio::new();
    s.capture();
    s.link();
    let original = s.state.clone();
    s.edit(json!({"kind":"complete","meetingId":s.meeting}))
        .unwrap();
    let completed = s.timeline()["completed"].clone();
    assert!(completed[s.meeting.as_str().unwrap()].is_number());
    s.edit(json!({"kind":"complete","meetingId":s.meeting}))
        .unwrap();
    assert_eq!(s.state["revision"], 5);
    s.correct("Corrected");
    let page = s
        .inspect(json!({"kind":"events","meetingId":s.meeting,"before":7}))
        .unwrap();
    assert_eq!(page["events"][0]["action"], "agenda.reply");
    assert_eq!(page["events"][0]["target"], s.reply);
    for key in ["device", "change"] {
        Uuid::parse_str(page["events"][0][key].as_str().unwrap()).unwrap();
    }
    let compare = json!({"kind":"compare","revision":6});
    let details = s.inspect(compare.clone()).unwrap();
    assert_eq!(details["changes"][0]["before"]["text"], "Original");
    assert_eq!(details["changes"][0]["after"]["text"], "Corrected");
    assert_eq!(details["canRestore"], true);
    assert_eq!(details["canUndo"], true);
    s.correct("Newer");
    let mut request =
        json!({"kind":"restore","revision":6,"reviewedAt":details["reviewedAt"],"after":false});
    assert_eq!(s.edit(request.clone()), Err("stale_revision"));
    assert_eq!(s.undo(6), Err("timeline_conflict"));
    let fresh = s.inspect(compare).unwrap();
    assert_eq!(fresh["changes"][0]["current"]["text"], "Newer");
    assert_eq!(fresh["canUndo"], false);
    request["reviewedAt"] = fresh["reviewedAt"].clone();
    s.edit(request).unwrap();
    assert_eq!(s.state["revision"], 8);
    assert_eq!(s.timeline()["completed"], completed);
    for key in ["tasks", "links", "meetings", "replies"] {
        assert_eq!(s.state[key], original[key]);
    }
    s.edit(json!({"kind":"restore","revision":6,"reviewedAt":8,"after":true}))
        .unwrap();
    assert_eq!(s.state["replies"][0]["text"], "Corrected");
    assert_eq!(s.state["replies"][1]["text"], "Original");
}

/// Retry and expiry never duplicate the linked task or overwrite its later status.
#[test]
fn restore_meeting_without_restoring_task_state() {
    let mut s = Studio::new();
    s.link();
    let before = s.state.clone();
    s.remove();
    for key in ["meetings", "points", "replies", "links"] {
        assert_eq!(s.state[key], json!([]));
    }
    let item = &s.timeline()["bin"][0];
    assert_eq!(item["id"], s.meeting);
    assert_eq!(
        item["expires"].as_i64().unwrap() - item["deleted"].as_i64().unwrap(),
        30 * 86_400_000i64
    );
    assert_eq!(
        s.send(json!({"kind":"rename","meetingId":s.meeting,"title":"Hidden"})),
        Err("timeline_conflict")
    );
    s.task("status", json!("completed"));
    s.undo(4).unwrap();
    assert_eq!(s.timeline()["bin"], json!([]));
    assert_eq!(s.timeline()["events"][2]["undone"], true);
    assert_eq!(s.state["occurrences"][0]["status"], "completed");
    for key in ["meetings", "points", "replies", "links", "images"] {
        assert_eq!(s.state[key], before[key]);
    }
    assert_eq!(s.undo(4), Err("timeline_conflict"));
    assert_eq!(s.state["revision"], 6);
}

/// Deleting one of two same-title tasks leaves its shared blob and the other link intact.
#[test]
fn grouped_creation_reversed_once_after_independent_edits() {
    let mut s = Studio::new();
    s.link();
    s.link();
    let image = s.state["images"][1].clone();
    let kept = s.state["tasks"][1].clone();
    let group = s.inspect(json!({"kind":"compare","revision":3})).unwrap();
    assert_eq!(group["canRestore"], false);
    assert!(!group.to_string().contains(PNG));
    assert!(group["changes"].as_array().unwrap().len() >= 7);
    s.undo(3).unwrap();
    assert_eq!(s.state["images"], json!([image]));
    assert_eq!(s.state["tasks"], json!([kept]));
    assert_eq!(s.state["links"].as_array().unwrap().len(), 1);
    assert_eq!(s.undo(3), Err("timeline_conflict"));
    daymark_core::storage::verify(s.owner.connection(false).unwrap()).unwrap();
}

/// Reversal runs in reverse order. A conflict at the final row rolls back the earlier deletions.
#[test]
fn failed_inverse_retains_every_link_and_marker() {
    let mut s = Studio::new();
    s.link();
    s.task("priority", json!(2));
    assert_eq!(s.undo(3), Err("timeline_conflict"));
    let check = execute(
        s.owner.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap();
    assert_eq!(check, s.state);
    s.remove();
    s.task("delete", json!(true));
    assert_eq!(s.undo(5), Err("timeline_conflict"));
    assert_eq!(
        s.inspect(json!({"kind":"compare","revision":5})),
        Err("timeline_conflict")
    );
    s.undo(6).unwrap();
    s.undo(5).unwrap();
    assert_eq!(s.state["tasks"][0]["priority"], 2);
    assert_eq!(s.state["meetings"][0]["id"], s.meeting);
}

/// Restoring a deleted answer restores the same identity and recomputes unanswered status.
#[test]
fn restore_answer_and_validate_policy() {
    let mut s = Studio::new();
    for days in [0, 3651] {
        assert_eq!(
            s.edit(json!({"kind":"retention","days":days})),
            Err("invalid_request")
        );
    }
    s.edit(json!({"kind":"retention","days":30})).unwrap();
    assert_eq!(s.state["revision"], 2);
    s.edit(json!({"kind":"retention","days":7})).unwrap();
    assert_eq!(s.timeline()["days"], 7);
    s.send(json!({"kind":"agenda","edit":{"kind":"removeReply","meetingId":s.meeting,"pointId":s.point,"replyId":s.reply}})).unwrap();
    assert_eq!(s.state["points"][0]["awaitingReply"], true);
    let item = &s.timeline()["bin"][0];
    assert_eq!(item["kind"], "reply");
    assert_eq!(
        item["expires"].as_i64().unwrap() - item["deleted"].as_i64().unwrap(),
        7 * 86_400_000
    );
    s.undo(4).unwrap();
    assert_eq!(s.state["replies"][0]["id"], s.reply);
    assert_eq!(s.state["points"][0]["awaitingReply"], false);
    assert_eq!(s.undo(999), Err("invalid_request"));
    assert_eq!(
        s.edit(json!({"kind":"complete","meetingId":Uuid::new_v4().to_string()})),
        Err("out_of_scope")
    );
    assert_eq!(
        s.edit(json!({"kind":"restore","revision":2,"after":false,"reviewedAt":5})),
        Err("timeline_conflict")
    );
}

/// Move the synthetic record's original clock without adding a time override to any public command.
fn age(studio: &mut Studio, elapsed: i64) {
    let db = studio.owner.connection(true).unwrap();
    db.execute(
        "UPDATE recycle SET deleted_ms=cast(unixepoch('subsec')*1000 AS INTEGER)-?1*86400000,
        expires_ms=cast(unixepoch('subsec')*1000 AS INTEGER)+(30-?1)*86400000",
        [elapsed],
    )
    .unwrap();
    db.execute("UPDATE timeline_delta SET latest=json_set(latest,'$.deleted_ms',
        (SELECT deleted_ms FROM recycle LIMIT 1),'$.expires_ms',(SELECT expires_ms FROM recycle LIMIT 1))
        WHERE entity='recycle'",[]).unwrap();
}

/// A day before expiry recovery works. At the deadline the old operation cannot bypass retention.
#[test]
fn thirty_day_boundary_keeps_tombstones_and_independent_bytes() {
    let mut s = Studio::new();
    s.link();
    s.remove();
    age(&mut s, 29);
    s.undo(4).unwrap();
    assert_eq!(s.state["replies"][0]["id"], s.reply);
    s.remove();
    s.task("delete", json!(true));
    age(&mut s, 30);
    assert_eq!(s.undo(6), Err("timeline_conflict"));
    assert_eq!(s.undo(7), Err("timeline_conflict"));
    assert_eq!(
        s.inspect(json!({"kind":"compare","revision":2})),
        Err("timeline_conflict")
    );
    s.edit(json!({"kind":"retention","days":9})).unwrap();
    assert_eq!(s.timeline()["bin"], json!([]));
    let db = s.owner.connection(false).unwrap();
    let counts: (i64, i64, i64) = db
        .query_row(
            "SELECT (SELECT count(*) FROM recycle WHERE name=''),
       (SELECT count(*) FROM resource_blob),(SELECT count(*) FROM reply WHERE text='Removed')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(counts, (2, 1, 1));
    daymark_core::storage::verify(db).unwrap();
}

/// Alternate forms of the same drop remain one reversible action even when one key overlaps.
#[test]
fn grouped_plan_overlap_and_later_edit() {
    let mut s = Studio::new();
    s.link();
    let original = s.state["occurrences"].clone();
    let id = &original[0]["id"];
    let task = s.state["tasks"][0]["id"].clone();
    let intent = json!({"kind":"workflow","feature":"planner","edit":{"kind":"move","destinations":[
        {"taskId":task,"occurrenceId":id,"from":"2032-01-05","to":"2032-01-07"},
        {"taskId":task,"occurrenceId":id,"from":"2032-01-07","to":"2032-01-08"}]}});
    s.send(intent.clone()).unwrap();
    assert_eq!(
        s.inspect(json!({"kind":"compare","revision":4})).unwrap()["canUndo"],
        true
    );
    s.capture();
    s.undo(4).unwrap();
    assert_eq!(s.state["occurrences"], original);
    s.send(intent).unwrap();
    s.task("status", json!("waiting"));
    assert_eq!(s.undo(7), Err("timeline_conflict"));
}

/// A later topic with a normalized equivalent name invalidates the original rename's inverse.
#[test]
fn undo_rename_preserves_distinct_names() {
    let mut s = Studio::new();
    let name = s.state["topics"][0]["title"]
        .as_str()
        .unwrap()
        .to_uppercase();
    s.send(json!({"kind":"manageTopic","edit":{"topicId":s.state["topicIds"][0],"field":"title","value":"Other"}})).unwrap();
    let query = json!({"kind":"compare","revision":3});
    assert_eq!(s.inspect(query.clone()).unwrap()["canUndo"], true);
    s.send(json!({"kind":"topic","title":name})).unwrap();
    assert_eq!(s.inspect(query).unwrap()["canUndo"], false);
    assert_eq!(s.undo(3), Err("timeline_conflict"));
    let state = execute(
        s.owner.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap();
    assert_eq!(state, s.state);
}

/// Portable history cannot inject table identifiers, column names or executable expressions.
#[test]
fn only_checked_versions_can_change_rows() {
    let mut s = Studio::new();
    assert_eq!(
        s.inspect(json!({"kind":"compare","revision":42})),
        Err("invalid_request")
    );
    s.remove();
    assert_eq!(
        s.edit(json!({"kind":"deleteMeeting","meetingId":s.meeting})),
        Err("timeline_conflict")
    );
    let db = s.owner.connection(true).unwrap();
    db.execute(
        "UPDATE timeline_delta SET entity='repository' WHERE revision=3",
        [],
    )
    .unwrap();
    assert_eq!(s.undo(3), Err("invalid_request"));
    let db = s.owner.connection(true).unwrap();
    db.execute(
        "UPDATE timeline_delta SET entity='meeting',latest='{}' WHERE revision=3",
        [],
    )
    .unwrap();
    assert_eq!(s.undo(3), Err("timeline_conflict"));
}
