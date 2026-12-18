//! Native conformance for meeting actions, including persistent failures and retries.
//! Mirrors tests/support/command-cases.ts using only disposable, synthetic data.

use daymark_core::{meetings::execute, storage::Owner};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Generate each record and mutation identity independently.
fn id() -> String {
    Uuid::new_v4().to_string()
}

/// Open an empty repository with a Unicode name. The caller owns its lifetime.
fn fresh() -> (TempDir, Owner) {
    let dir = tempdir().unwrap();
    let owner = Owner::create(&dir.path().join("Studio-例.daymark")).unwrap();
    (dir, owner)
}

/// Send a successful command through the same repository connection as the host.
fn send(owner: &mut Owner, request: Value) -> Value {
    execute(
        owner.connection(request["kind"] != "read").unwrap(),
        request,
    )
    .unwrap()
}

/// Read the latest state independently from a previous write's acknowledgement.
fn read(owner: &mut Owner) -> Value {
    send(owner, json!({"version":1,"kind":"read"}))
}

/// Supply a fresh envelope for a new intent. Preserve it for any subsequent retry.
fn write(revision: u32, mut payload: Value) -> Value {
    payload["version"] = json!(1);
    payload["mutationId"] = json!(id());
    payload["expectedRevision"] = json!(revision);
    payload
}

/// Seed the first user topic without relying on fixed IDs or preinstalled content.
fn first_topic(owner: &mut Owner) -> Value {
    let name = format!("Studio ☀ {}", id());
    let saved = send(owner, write(0, json!({"kind":"topic","title":name})));
    assert_eq!(saved["topics"][0]["title"], name);
    saved["topicIds"][0].clone()
}

/// Prepare a task tied to the last saved reply with a separate plan and deadline.
fn from_reply(notes: &Value) -> Value {
    json!({
        "version":1,"kind":"addAction","mutationId":id(),"expectedRevision":notes["revision"],
        "meetingId": notes["meetings"].as_array().unwrap().last().unwrap()["id"],
        "replyId": notes["replies"].as_array().unwrap().last().unwrap()["id"],
        "action":{"title":format!("Adjust light {}",id()),"planned":["2032-01-02"],"due":"2032-01-07"}
    })
}

/// Check both directions after a normal close and a Friday-to-Monday move.
#[test]
fn action_returns_to_exact_reply_after_rename_and_reopen() {
    let (_dir, mut owner) = fresh();
    let topic = first_topic(&mut owner);
    let title = format!("Studio {}", id());
    let text = format!(
        "試験 studio {}\n  Second line ✨\n{}",
        id(),
        "Long wrapped reply ".repeat(20).trim_end()
    );
    let first = send(
        &mut owner,
        write(1, json!({"kind":"capture","topicId":topic,"meeting":title})),
    );
    let notes = send(
        &mut owner,
        write(
            2,
            json!({
                "kind":"capture","topicId":topic,"meeting":title,
                "point":{"text":"Light","reply":text}
            }),
        ),
    );
    assert_eq!(notes["tasks"], json!([]));
    let request = from_reply(&notes);
    let saved = send(&mut owner, request.clone());
    let task = &saved["tasks"][0]["id"];
    let instance = &saved["occurrences"][0]["id"];
    let meeting = &notes["meetings"][1]["id"];
    assert_eq!(saved["tasks"][0]["topicId"], topic);
    assert_ne!(meeting, task);
    assert_ne!(request["replyId"], *task);
    let moved = send(
        &mut owner,
        write(
            4,
            json!({
                "kind":"move","taskId":task,"occurrenceId":instance,"from":"2032-01-02","to":"2032-01-05"
            }),
        ),
    );
    assert_eq!(moved["links"], saved["links"]);
    let renamed = send(
        &mut owner,
        write(
            5,
            json!({"kind":"rename","meetingId":meeting,"title":"Studio B"}),
        ),
    );
    let path = owner.path().to_owned();
    drop(owner);
    let mut reopened = Owner::open(&path).unwrap();
    assert_eq!(send(&mut reopened, request.clone()), saved);
    let state = read(&mut reopened);
    assert_eq!(state, renamed);
    assert_eq!(state["revision"], 6);
    assert_eq!(state["meetings"][0], first["meetings"][0]);
    assert_eq!(state["meetings"][1]["title"], "Studio B");
    let point = &state["points"][0]["id"];
    assert_eq!(
        state["points"],
        json!([{"id":point,"meetingId":meeting,"text":"Light","awaitingReply":false}])
    );
    assert_eq!(
        state["replies"],
        json!([{"id":request["replyId"],"pointId":point,"text":text}])
    );
    assert_eq!(
        state["links"],
        json!([{
            "kind":"action","meetingId":meeting,"taskId":task,"pointId":point,"replyId":request["replyId"]
        }])
    );
    assert_eq!(
        state["occurrences"],
        json!([{
            "id":instance,"taskId":task,"planned":["2032-01-05"],"due":"2032-01-07","status":"todo","originalKey":null
        }])
    );
}

/// Include activity and receipts so a failure cannot leave hidden writes behind.
fn counts(db: &Connection) -> [i64; 6] {
    db.query_row(
        "SELECT (SELECT count(*) FROM task), (SELECT count(*) FROM occurrence),
            (SELECT count(*) FROM meeting_task), (SELECT count(*) FROM change_record),
            (SELECT count(*) FROM revision WHERE revision>0), (SELECT count(*) FROM mutation_receipt)",
        [],|row|Ok([row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?])
    ).unwrap()
}

/// Reject without altering visible or hidden state or returning any draft content.
fn reject(owner: &mut Owner, request: Value, code: &str) {
    let before = read(owner);
    let db = owner.connection(true).unwrap();
    let totals = counts(db);
    assert_eq!(execute(db, request), Err(code));
    assert_eq!(counts(db), totals);
    assert_eq!(read(owner), before);
}

/// Fail at the relationship boundary and again after activity has been staged.
#[test]
fn action_failure_leaves_only_saved_notes_and_the_same_intent_can_retry() {
    let (_dir, mut owner) = fresh();
    let topic = first_topic(&mut owner);
    let notes = send(
        &mut owner,
        write(
            1,
            json!({
                "kind":"capture","topicId":topic,"meeting":"Studio",
                "point":{"text":"Light","reply":format!("Keep {}\nThis line too",id())}
            }),
        ),
    );
    let request = from_reply(&notes);
    assert_eq!(counts(owner.connection(false).unwrap()), [0, 0, 0, 2, 2, 2]);
    for table in ["meeting_task", "mutation_receipt"] {
        owner
            .connection(true)
            .unwrap()
            .execute_batch(&format!(
                "CREATE TEMP TRIGGER fail_write BEFORE INSERT ON {table}
             WHEN (SELECT count(*) FROM task)=1 BEGIN SELECT RAISE(ABORT,'synthetic'); END;"
            ))
            .unwrap();
        reject(&mut owner, request.clone(), "storage_error");
        owner
            .connection(true)
            .unwrap()
            .execute_batch("DROP TRIGGER fail_write")
            .unwrap();
    }
    assert_eq!(read(&mut owner), notes);
    // Drop the acknowledgement, then deliver this same intent twice.
    drop(send(&mut owner, request.clone()));
    let saved = send(&mut owner, request.clone());
    assert_eq!(send(&mut owner, request.clone()), saved);
    assert_eq!(saved["tasks"][0]["title"], request["action"]["title"]);
    assert_eq!(counts(owner.connection(false).unwrap()), [1, 1, 1, 3, 3, 3]);
    let target: String = owner
        .connection(false)
        .unwrap()
        .query_row(
            "SELECT affected_id FROM change_record JOIN revision USING(change_id)
         WHERE operation='addAction' AND base_revision=2 AND revision=3",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(saved["tasks"][0]["id"], target);
    let mut stale = request.clone();
    stale["mutationId"] = json!(id());
    reject(&mut owner, stale, "stale_revision");
    let mut conflict = request;
    conflict["action"]["title"] = json!("Another task");
    reject(&mut owner, conflict, "mutation_conflict");
}

/// Matching titles and reply text cannot authorize cross-meeting links.
#[test]
fn duplicate_text_does_not_change_ownership() {
    let (_dir, mut owner) = fresh();
    let topic = first_topic(&mut owner);
    let payload = json!({"kind":"capture","topicId":topic,"meeting":"Studio","point":{"text":"Question","reply":id()}});
    let first = send(&mut owner, write(1, payload.clone()));
    let second = send(&mut owner, write(2, payload));
    let valid = from_reply(&second);
    let mut mismatched = valid.clone();
    mismatched["meetingId"] = first["meetings"][0]["id"].clone();
    reject(&mut owner, mismatched, "out_of_scope");
    let saved = send(&mut owner, valid);
    assert_eq!(saved["links"][0]["replyId"], second["replies"][1]["id"]);
    assert_ne!(saved["links"][0]["replyId"], first["replies"][0]["id"]);
    let rename = write(
        4,
        json!({"kind":"rename","meetingId":second["meetings"][1]["id"],"title":" Studio "}),
    );
    assert_eq!(send(&mut owner, rename.clone()), saved);
    assert_eq!(send(&mut owner, rename), saved);
    assert_eq!(counts(owner.connection(false).unwrap()), [1, 1, 1, 4, 4, 5]);
    reject(
        &mut owner,
        write(
            4,
            json!({"kind":"rename","meetingId":id(),"title":"Studio"}),
        ),
        "out_of_scope",
    );
}

/// Exercise the agenda and new-action distinction with the same task title.
#[test]
fn unlinked_work_and_new_meeting_actions_keep_separate_relationships() {
    let (_dir, mut owner) = fresh();
    let topic = first_topic(&mut owner);
    let title = format!("Action {}", id());
    let ordinary = send(
        &mut owner,
        write(
            1,
            json!({"kind":"task","topicId":topic,"action":{"title":title}}),
        ),
    );
    let existing = &ordinary["tasks"][0]["id"];
    assert_eq!(ordinary["links"], json!([]));
    let mut request = write(
        2,
        json!({
            "kind":"capture","topicId":topic,"meeting":"\u{feff}Studio ",
            "point":{"text":"Light","reply":"\n Lamp\n \nBulb\t","agendaTaskId":existing},
            "action":{"title":title,"planned":["2032-03-01","2032-02-29","2032-02-29"]}
        }),
    );
    let saved = send(&mut owner, request.clone());
    let meeting = &saved["meetings"][0]["id"];
    let point = &saved["points"][0]["id"];
    let reply = &saved["replies"][0]["id"];
    let created = &saved["tasks"][1]["id"];
    assert_ne!(existing, created);
    assert_eq!(saved["tasks"][1]["status"], "todo");
    assert_eq!(saved["replies"][0]["text"], "Lamp\n \nBulb");
    assert_eq!(
        saved["links"],
        json!([
            {"kind":"agenda","meetingId":meeting,"pointId":point,"replyId":null,"taskId":existing},
            {"kind":"action","meetingId":meeting,"pointId":point,"replyId":reply,"taskId":created}
        ])
    );
    assert_eq!(
        saved["occurrences"][1]["planned"],
        json!(["2032-02-29", "2032-03-01"])
    );
    request["action"] = json!({"due":null,"title":title,"planned":["2032-02-29","2032-03-01"]});
    request["meeting"] = json!("Studio");
    request["point"]["reply"] = json!("Lamp\n \nBulb");
    assert_eq!(send(&mut owner, request), saved);
}

/// A meeting can have only a point, or only an action with no scheduling.
#[test]
fn optional_capture_fields_and_independent_repository_receipts() {
    let (_dir, mut owner) = fresh();
    let (_other_dir, mut other) = fresh();
    let topic = first_topic(&mut owner);
    let second = first_topic(&mut other);
    let mut request = write(
        1,
        json!({
            "kind":"capture","topicId":topic,"meeting":"Studio","action":{"title":id()}
        }),
    );
    let saved = send(&mut owner, request.clone());
    assert_eq!(saved["points"], json!([]));
    assert_eq!(saved["replies"], json!([]));
    assert_eq!(
        saved["links"],
        json!([{
            "kind":"action","taskId":saved["tasks"][0]["id"],"meetingId":saved["meetings"][0]["id"],
            "pointId":null,"replyId":null
        }])
    );
    assert_eq!(saved["occurrences"][0]["planned"], json!([]));
    assert!(saved["occurrences"][0]["due"].is_null());
    reject(&mut other, request.clone(), "out_of_scope");
    request["topicId"] = second;
    let independent = send(&mut other, request);
    assert_ne!(independent["repositoryId"], saved["repositoryId"]);
    assert_ne!(independent["meetings"][0]["id"], saved["meetings"][0]["id"]);
    let mut note = write(
        2,
        json!({
            "kind":"capture","topicId":topic,"meeting":"Studio","point":{"text":"Light","agendaTaskId":independent["tasks"][0]["id"]}
        }),
    );
    reject(&mut owner, note.clone(), "out_of_scope");
    note["point"] = json!({"text":"Light"});
    let unanswered = send(&mut owner, note);
    assert_eq!(
        unanswered["points"][0]["meetingId"],
        unanswered["meetings"][1]["id"]
    );
    assert_eq!(unanswered["replies"], json!([]));
    assert_eq!(unanswered["links"], saved["links"]);
}

/// Seed two distinct occurrences of one task to test collision behavior before
/// the recurring-task editor exists. No extra production command is exposed.
fn two_occurrences(owner: &mut Owner) -> Value {
    let topic = first_topic(owner);
    let task = send(
        owner,
        write(
            1,
            json!({
                "kind":"task","topicId":topic,"action":{
                    "title":id(),"planned":["2032-01-02","2032-01-06"],"due":"2032-01-07"
                }
            }),
        ),
    );
    let second = id();
    let db = owner.connection(true).unwrap();
    db.execute(
        "INSERT INTO occurrence(id,task_id) VALUES(?,?)",
        [second.as_str(), task["tasks"][0]["id"].as_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO planned_day(occurrence_id,day) VALUES(?,'2032-01-05')",
        [second],
    )
    .unwrap();
    db.execute("UPDATE occurrence SET status='in_progress'", [])
        .unwrap();
    let before = read(owner);
    assert_eq!(before["tasks"][0]["status"], "in_progress");
    before
}

/// Target only the first occurrence's Friday assignment.
fn move_request(before: &Value, day: &str) -> Value {
    write(
        2,
        json!({
            "kind":"move","taskId":before["tasks"][0]["id"],"occurrenceId":before["occurrences"][0]["id"],
            "from":"2032-01-02","to":day
        }),
    )
}

/// Distinct occurrences on one day survive. Duplicate assignments merge only within one occurrence.
#[test]
fn moving_an_assignment_preserves_all_other_occurrences_and_earlier_receipts() {
    for (day, planned, revision) in [
        ("2032-01-05", json!(["2032-01-05", "2032-01-06"]), 3),
        ("2032-01-06", json!(["2032-01-06"]), 3),
        ("2032-01-02", json!(["2032-01-02", "2032-01-06"]), 2),
    ] {
        let (_dir, mut owner) = fresh();
        let mut expected = two_occurrences(&mut owner);
        let mut request = move_request(&expected, day);
        expected["revision"] = json!(revision);
        expected["occurrences"][0]["planned"] = planned;
        let moved = send(&mut owner, request.clone());
        if revision == 3 {
            let event = &moved["workflows"]["timeline"]["events"][0];
            assert_eq!(event["action"], "move");
            assert_eq!(event["target"], expected["occurrences"][0]["id"]);
            expected["workflows"]["timeline"]["events"]
                .as_array_mut()
                .unwrap()
                .insert(0, event.clone());
        }
        assert_eq!(moved, expected);
        assert_eq!(
            send(
                &mut owner,
                json!({"version":1,"kind":"read","expectedRevision":revision})
            ),
            expected
        );
        let current = send(
            &mut owner,
            write(revision, json!({"kind":"topic","title":id()})),
        );
        assert_eq!(send(&mut owner, request.clone()), expected);
        request["to"] = json!("2032-01-12");
        reject(&mut owner, request.clone(), "mutation_conflict");
        request["mutationId"] = json!(id());
        reject(&mut owner, request, "stale_revision");
        assert_eq!(read(&mut owner), current);
    }
}

/// Confirm ownership checks precede plan checks and apply to both IDs together.
#[test]
fn a_move_requires_a_local_pair_and_an_existing_assignment() {
    let (_dir, mut owner) = fresh();
    let before = two_occurrences(&mut owner);
    let request = move_request(&before, "2032-01-05");
    for (key, value, reason) in [
        ("taskId", id(), "out_of_scope"),
        ("occurrenceId", id(), "out_of_scope"),
        ("from", "2032-01-01".to_owned(), "missing_plan"),
        ("to", "2031-02-29".to_owned(), "invalid_date"),
    ] {
        let mut bad = request.clone();
        bad[key] = json!(value);
        reject(&mut owner, bad, reason);
    }
    let second = send(
        &mut owner,
        write(
            2,
            json!({
                "kind":"task","topicId":before["topicIds"][0],"action":{"title":id()}
            }),
        ),
    );
    let mut mismatch = request;
    mismatch["expectedRevision"] = json!(3);
    mismatch["taskId"] = second["tasks"][1]["id"].clone();
    reject(&mut owner, mismatch, "out_of_scope");
}

/// Enforce the JSON envelope before reading, even when supplied on a read-only handle.
#[test]
fn invalid_versions_revisions_and_repository_selectors_are_rejected() {
    let (_dir, mut owner) = fresh();
    for (request, code) in [
        (json!({"version":2,"kind":"read"}), "unsupported_version"),
        (json!({"version":1,"kind":"erase"}), "unknown_command"),
        (
            json!({"version":1,"kind":"read","expectedRevision":1}),
            "stale_revision",
        ),
        (
            json!({"version":1,"kind":"read","repositoryId":id()}),
            "invalid_request",
        ),
        (
            json!({"version":1,"kind":"read","mutationId":id()}),
            "invalid_request",
        ),
        (json!({"version":"1","kind":"read"}), "invalid_request"),
        (json!(null), "invalid_request"),
    ] {
        reject(&mut owner, request, code);
    }
    for value in [
        json!(-1),
        json!(0.1),
        json!("1"),
        json!(null),
        json!(9_007_199_254_740_992_i64),
    ] {
        reject(
            &mut owner,
            json!({"version":1,"kind":"read","expectedRevision":value}),
            "invalid_request",
        );
    }
    let empty = read(&mut owner);
    assert_eq!(empty["revision"], 0);
    assert_eq!(empty["topics"], json!([]));
    let path = owner.path().to_owned();
    drop(owner);
    let mut preview = Owner::preview(&path).unwrap();
    assert_eq!(read(&mut preview), empty);
}

/// Check extra nested fields, invalid IDs, blank text and explicit nulls.
#[test]
fn invalid_capture_inputs_cannot_create_partial_records() {
    let (_dir, mut owner) = fresh();
    let topic = first_topic(&mut owner);
    let request = write(1, json!({"kind":"capture","topicId":topic,"meeting":id()}));
    let mut non_v4 = id();
    non_v4.replace_range(14..15, "1");
    let mut upper = id();
    upper.replace_range(0..1, "A");
    for (field, value) in [
        ("meeting", json!(" \n\t\u{feff}")),
        ("mutationId", json!(upper)),
        ("topicId", json!(non_v4)),
        ("topicId", json!("bad")),
        ("point", json!(null)),
        ("point", json!({"text":"Light","reply":" "})),
        ("point", json!({"text":"Light","agendaTaskId":null})),
        ("point", json!({"text":"Light","repositoryId":id()})),
        ("action", json!([])),
        ("action", json!({"title":7})),
        ("action", json!({"title":"Light","extra":true})),
        ("action", json!({"title":"Light","planned":"2032-01-01"})),
        ("action", json!({"title":"Light","planned":[null]})),
        ("action", json!({"title":"Light","due":false})),
        ("path", json!("untrusted")),
    ] {
        let mut bad = request.clone();
        bad[field] = value;
        reject(&mut owner, bad, "invalid_request");
    }
}

/// Reject bad days in both lists and deadlines, then accept the calendar limits.
#[test]
fn dates_must_be_calendar_days_without_offsets() {
    let (_dir, mut owner) = fresh();
    let topic = first_topic(&mut owner);
    let mut request = write(1, json!({"kind":"capture","topicId":topic,"meeting":id()}));
    for bad in [
        "",
        "0000-01-01",
        "2032-04-31",
        "2032-13-01",
        "2032-00-01",
        "2032-02-00",
        "2032-2-29",
        "1900-02-29",
        "2032-02-30",
        "20é2-02-29",
        "2032-0x-12",
        "2032-02-29T00:00:00Z",
    ] {
        request["action"] = json!({"title":"Light","planned":["2032-01-01",bad]});
        reject(&mut owner, request.clone(), "invalid_date");
        request["action"] = json!({"title":"Light","due":bad});
        reject(&mut owner, request.clone(), "invalid_date");
    }
    let days = json!(["0001-01-01", "2000-02-29", "9999-12-31"]);
    request["action"] = json!({"title":"Light","planned":days});
    assert_eq!(send(&mut owner, request)["occurrences"][0]["planned"], days);
}

/// Force journal pages to disk, then stop after the real action link insert
/// without reaching commit, normal rollback or application shutdown.
fn interrupt_action(path: &std::path::Path, seed: &str) {
    use rusqlite::trace::{TraceEvent, TraceEventCodes};
    let mut owner = Owner::create(path).unwrap();
    let topic = first_topic(&mut owner);
    let notes = send(
        &mut owner,
        write(
            1,
            json!({
                "kind":"capture","topicId":topic,"meeting":"Studio",
                "point":{"text":"Light","reply":format!("Saved {seed}\n第二行")}
            }),
        ),
    );
    let mut action = from_reply(&notes);
    action["action"]["title"] = json!("Synthetic task ".repeat(8192));
    let db = owner.connection(true).unwrap();
    db.execute_batch("PRAGMA cache_size=2; PRAGMA cache_spill=ON;")
        .unwrap();
    db.trace_v2(
        TraceEventCodes::SQLITE_TRACE_PROFILE,
        Some(|event: TraceEvent<'_>| {
            if let TraceEvent::Profile(statement, _) = event
                && statement.sql().starts_with("INSERT INTO meeting_task(")
            {
                std::process::exit(73);
            }
        }),
    )
    .unwrap();
    execute(db, action).unwrap();
    panic!("did not interrupt the action before commit");
}

/// Crash the child only in a freshly created synthetic file. Recover in a different
/// file, then restart and verify the saved reply and absence of partial work.
#[test]
fn interrupted_action_recovers_last_saved_reply() {
    use std::{env, path::Path, process::Command};
    if let Some(path) = env::var_os("DAYMARK_TEST_NEW_MEETING_FILE") {
        interrupt_action(
            Path::new(&path),
            &env::var("DAYMARK_TEST_MEETING_TOKEN").unwrap(),
        );
    }
    let dir = tempdir().unwrap();
    let path = dir.path().join("source.daymark");
    let target = dir.path().join("recovered.daymark");
    let seed = id();
    let status = Command::new(env::current_exe().unwrap())
        .args(["--exact", "interrupted_action_recovers_last_saved_reply"])
        .env("DAYMARK_TEST_NEW_MEETING_FILE", &path)
        .env("DAYMARK_TEST_MEETING_TOKEN", &seed)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(73));
    assert_eq!(Owner::open(&path).err(), Some("interrupted"));
    daymark_core::storage::recover_copy(&path, &target).unwrap();
    let mut recovered = Owner::open(&target).unwrap();
    let notes = read(&mut recovered);
    assert_eq!(notes["revision"], 2);
    assert_eq!(notes["replies"][0]["text"], format!("Saved {seed}\n第二行"));
    assert_eq!(
        counts(recovered.connection(false).unwrap()),
        [0, 0, 0, 2, 2, 2]
    );
    assert_eq!(send(&mut recovered, from_reply(&notes))["revision"], 3);
}

/// One generated transparent test pixel. The command service treats it as opaque bytes.
const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/// Prepare an attachment intent only after committing the original note.
fn image_request(owner: &mut Owner) -> Value {
    let topic = first_topic(owner);
    let notes = send(
        owner,
        write(
            1,
            json!({
                "kind":"capture","topicId":topic,"meeting":"Studio",
                "point":{"text":"Light","reply":id()}
            }),
        ),
    );
    let mut request = from_reply(&notes);
    request["imagePng"] = json!(PIXEL);
    request
}

/// Ensure that the renderer and retry history see only the hash and size.
#[test]
fn png_bytes_survive_restart_and_duplicate_delivery_without_leaking_into_receipts() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use sha2::{Digest, Sha256};
    let (_dir, mut owner) = fresh();
    let mut request = image_request(&mut owner);
    let bytes = STANDARD.decode(PIXEL).unwrap();
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let saved = send(&mut owner, request.clone());
    assert_eq!(
        saved["images"],
        json!([{"taskId":saved["tasks"][0]["id"],"hash":hash,"size":bytes.len()}])
    );
    assert!(!saved.to_string().contains(PIXEL));
    let path = owner.path().to_owned();
    drop(owner);
    let mut reopened = Owner::open(&path).unwrap();
    assert_eq!(read(&mut reopened), saved);
    assert_eq!(send(&mut reopened, request.clone()), saved);
    let db = reopened.connection(false).unwrap();
    let stored: Vec<u8> = db
        .query_row(
            "SELECT bytes FROM resource_blob JOIN resource USING(hash)
          JOIN task_resource ON resource.id=resource_id WHERE task_id=?",
            [saved["tasks"][0]["id"].as_str().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, bytes);
    let receipt: String = db
        .query_row(
            "SELECT request || result FROM mutation_receipt WHERE result_revision=3",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!receipt.contains(PIXEL));
    assert!(receipt.contains(&hash));
    let mut changed = request.clone();
    changed.as_object_mut().unwrap().remove("imagePng");
    reject(&mut reopened, changed, "mutation_conflict");
    request["expectedRevision"] = json!(3);
    request["mutationId"] = json!(id());
    let again = send(&mut reopened, request);
    assert_eq!(again["images"].as_array().unwrap().len(), 2);
    let blobs: i64 = reopened
        .connection(false)
        .unwrap()
        .query_row("SELECT count(*) FROM resource_blob", [], |row| row.get(0))
        .unwrap();
    assert_eq!(blobs, 1);
}

/// Reject bad framing, malformed base64 and both encoded and decoded size overflows.
#[test]
fn invalid_images_and_failed_image_links_leave_no_orphan() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let (_dir, mut owner) = fresh();
    let request = image_request(&mut owner);
    let mut large = STANDARD.decode(PIXEL).unwrap();
    large.resize(1_048_577, 0);
    for image in [
        json!(null),
        json!("invalid!"),
        json!(STANDARD.encode([0; 68])),
        json!("iVBORw0KGgo="),
        json!(STANDARD.encode(large)),
        json!("A".repeat(1_398_108)),
    ] {
        let mut bad = request.clone();
        bad["imagePng"] = image;
        reject(&mut owner, bad, "invalid_request");
    }
    let capture = write(
        2,
        json!({"kind":"capture","topicId":read(&mut owner)["topicIds"][0],"meeting":"Studio","imagePng":PIXEL}),
    );
    reject(&mut owner, capture, "invalid_request");
    owner
        .connection(true)
        .unwrap()
        .execute_batch(
            "CREATE TEMP TRIGGER fail_attachment BEFORE INSERT ON task_resource
        BEGIN SELECT RAISE(ABORT,'synthetic'); END;",
        )
        .unwrap();
    reject(&mut owner, request.clone(), "storage_error");
    let db = owner.connection(true).unwrap();
    let records:i64=db.query_row(
        "SELECT (SELECT count(*) FROM resource_blob)+(SELECT count(*) FROM resource)+(SELECT count(*) FROM task_resource)",[],|row|row.get(0)
    ).unwrap();
    assert_eq!(records, 0);
    db.execute_batch("DROP TRIGGER fail_attachment").unwrap();
    assert_eq!(
        send(&mut owner, request)["images"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

/// Exercise the complete command-to-backup path including the resource bytes and exact link.
#[test]
fn disconnected_copy_keeps_the_image_on_the_same_task() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use daymark_core::recovery;
    let (dir, mut owner) = fresh();
    let request = image_request(&mut owner);
    let mut expected = send(&mut owner, request);
    let backup = dir.path().join("transfer.daymark-backup");
    let other = dir.path().join("independent.daymark");
    let report = recovery::snapshot(owner.connection(false).unwrap(), &backup).unwrap();
    drop(owner);
    let copy =
        recovery::independent_copy(&backup, report["token"].as_str().unwrap(), &other).unwrap();
    assert_ne!(copy["repositoryId"], expected["repositoryId"]);
    expected["repositoryId"] = copy["repositoryId"].clone();
    let mut restored = Owner::open(&other).unwrap();
    assert_eq!(read(&mut restored), expected);
    let bytes: Vec<u8> = restored
        .connection(false)
        .unwrap()
        .query_row(
            "SELECT bytes FROM resource_blob JOIN resource USING(hash)
         JOIN task_resource ON resource.id=resource_id WHERE task_id=?",
            [expected["images"][0]["taskId"].as_str().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(STANDARD.encode(bytes), PIXEL);
}
