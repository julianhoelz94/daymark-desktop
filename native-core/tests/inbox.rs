//! Repository-bound captures and atomic filing using disposable generated repositories.

use daymark_core::{
    Result, meetings,
    session::{Choice, Sessions},
    storage::Owner,
};
use serde_json::{Value, json};
use std::fs;
use uuid::Uuid;

/// Read the saved snapshot independently of any response retained by the window.
fn read(owner: &mut Owner) -> Value {
    meetings::execute(
        owner.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap()
}

/// Generate one complete, retryable command against a known revision.
fn command(state: &Value, mut operation: Value) -> Value {
    operation["version"] = json!(1);
    operation["expectedRevision"] = state["revision"].clone();
    operation["mutationId"] = json!(Uuid::new_v4().to_string());
    operation
}

/// Bind the Inbox dialog to the repository it displayed when opened.
fn inbox(state: &Value, mut edit: Value) -> Value {
    edit["repositoryId"] = state["repositoryId"].clone();
    command(
        state,
        json!({"kind":"workflow","feature":"inbox","edit":edit}),
    )
}

/// Submit an already prepared command, including an exact retry after a lost reply.
fn send(owner: &mut Owner, command: &Value) -> Result<Value> {
    meetings::execute(owner.connection(true)?, command.clone())
}

/// Seed a topic and an origin with independent names and stable random IDs.
fn meeting(owner: &mut Owner) -> Value {
    let empty = read(owner);
    let topic = send(
        owner,
        &command(
            &empty,
            json!({"kind":"topic","title":Uuid::new_v4().to_string()}),
        ),
    )
    .unwrap();
    send(
        owner,
        &command(
            &topic,
            json!({"kind":"capture","topicId":topic["topicIds"][0],"meeting":"研究ノート"}),
        ),
    )
    .unwrap()
}

/// Optional metadata stays alongside a literal stable reference in the idea body.
fn capture(state: &Value) -> Value {
    let meeting = &state["meetings"][0]["id"];
    let body = format!(
        "  🗒️\tRésumé\r\n@[Review](daymark://{}/meeting/{})  ",
        state["repositoryId"].as_str().unwrap(),
        meeting.as_str().unwrap()
    );
    inbox(
        state,
        json!({"kind":"capture","body":body,"originKind":"meeting","originId":meeting}),
    )
}

/// Locate the first idea in a single-item synthetic repository.
fn item(state: &Value) -> &Value {
    &state["workflows"]["inbox"]["items"][0]
}

/// File the selected idea without sending the original body or proposed destination ID.
fn file(state: &Value, as_kind: &str) -> Value {
    inbox(
        state,
        json!({"kind":"file","topicId":state["topicIds"][0],"id":item(state)["id"],"as":as_kind}),
    )
}

/// Use the ordinary history route to undo one selected action, including its associations.
fn undo(state: &Value, revision: i64) -> Value {
    command(
        state,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"undo","revision":revision}}),
    )
}

/// The selected repository remains authoritative even if another window has the exact same head.
#[test]
fn different_missing_and_locked_destinations_cannot_receive_a_capture() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("first.daymark");
    let other = root.path().join("second.daymark");
    let copy = root.path().join("readonly.daymark");
    drop(Owner::create(&path).unwrap());
    fs::copy(&path, &copy).unwrap();
    let mut host = Sessions::default();
    let locked_path = root.path().join("locked.daymark");
    let lease = Owner::create(&locked_path).unwrap();
    assert_eq!(
        host.dispatch("locked", json!({"kind":"open"}), Choice::File(lease.path())),
        Err("locked")
    );
    let initial = host
        .dispatch("A", json!({"kind":"open"}), Choice::File(&path))
        .unwrap();
    host.dispatch("B", json!({"kind":"create"}), Choice::File(&other))
        .unwrap();
    host.dispatch("C", json!({"kind":"open"}), Choice::File(&copy))
        .unwrap();
    let edit = json!({"kind":"capture","body":Uuid::new_v4().to_string()});
    let submit = json!({"kind":"execute","command":inbox(&initial,edit.clone())});
    for (window, error) in [
        ("B", "different_repository"),
        ("C", "read_only"),
        ("missing", "no_repository"),
        ("locked", "no_repository"),
    ] {
        assert_eq!(
            host.dispatch(window, submit.clone(), Choice::None),
            Err(error)
        );
    }
    host.attach("A", "another");
    let saved = host.dispatch("A", submit.clone(), Choice::None).unwrap();
    assert_eq!(
        host.dispatch("another", submit.clone(), Choice::None)
            .unwrap(),
        saved
    );
    let stale = json!({"kind":"execute","command":inbox(&initial,edit)});
    assert_eq!(
        host.dispatch("another", stale, Choice::None),
        Err("stale_revision")
    );
    host.close("A");
    host.dispatch("A", json!({"kind":"open"}), Choice::File(&other))
        .unwrap();
    assert_eq!(
        host.dispatch("A", submit, Choice::None),
        Err("different_repository")
    );
    let view = host
        .dispatch("A", json!({"kind":"current"}), Choice::None)
        .unwrap();
    assert_eq!(view["workflows"]["inbox"]["items"], json!([]));
}

/// Retry the same intent across a full process-style reopen and a deliberate late write failure.
#[test]
fn interrupted_filing_replays_once_and_undo_restores_the_original() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("interrupted.daymark");
    let mut owner = Owner::create(&path).unwrap();
    let initial = meeting(&mut owner);
    let save = capture(&initial);
    let state = send(&mut owner, &save).unwrap();
    assert_eq!(item(&state)["body"], save["edit"]["body"]);
    assert!(item(&state)["createdMs"].as_i64().unwrap() > 0);
    assert_eq!(item(&state)["originId"], initial["meetings"][0]["id"]);
    let mut changed = save.clone();
    changed["edit"]["body"] = json!("changed");
    assert_eq!(send(&mut owner, &changed), Err("mutation_conflict"));
    let submit = file(&state, "follow");
    owner
        .connection(true)
        .unwrap()
        .execute_batch(
            "CREATE TEMP TRIGGER interrupted BEFORE UPDATE ON inbox
        BEGIN SELECT RAISE(ABORT,'artificial failure'); END;",
        )
        .unwrap();
    assert_eq!(send(&mut owner, &submit), Err("storage_error"));
    assert_eq!(read(&mut owner), state);
    drop(owner);
    let mut owner = Owner::open(&path).unwrap();
    assert_eq!(send(&mut owner, &save).unwrap(), state);
    let filed = send(&mut owner, &submit).unwrap();
    assert_eq!(filed["revision"], 4);
    assert_eq!(
        filed["links"],
        json!([{"kind":"action","meetingId":item(&state)["originId"],
        "taskId":item(&filed)["filedId"],"pointId":null,"replyId":null}])
    );
    assert_eq!(item(&filed)["filedKind"], "task");
    assert_eq!(filed["tasks"][0]["title"], item(&state)["body"]);
    assert_eq!(filed["occurrences"][0]["taskId"], item(&filed)["filedId"]);
    assert_eq!(send(&mut owner, &file(&filed, "note")), Err("out_of_scope"));
    assert_eq!(send(&mut owner, &undo(&filed, 3)), Err("timeline_conflict"));
    drop(owner);
    let mut owner = Owner::open(&path).unwrap();
    assert_eq!(send(&mut owner, &submit).unwrap(), filed);
    let restored = send(&mut owner, &undo(&filed, 4)).unwrap();
    assert_eq!(restored["workflows"]["inbox"], state["workflows"]["inbox"]);
    for key in ["links", "tasks", "occurrences"] {
        assert_eq!(restored[key], json!([]));
    }
    assert_eq!(send(&mut owner, &submit).unwrap(), filed);
    assert_eq!(read(&mut owner), restored);
    assert_eq!(
        send(&mut owner, &undo(&restored, 4)),
        Err("timeline_conflict")
    );
    let removed = send(&mut owner, &undo(&restored, 3)).unwrap();
    assert_eq!(removed["workflows"]["inbox"]["items"], json!([]));
}

/// A closed request shape prevents accidental path or identity overrides in a private receipt.
#[test]
fn malformed_and_oversize_captures_leave_no_pending_items() {
    let root = tempfile::tempdir().unwrap();
    let mut owner = Owner::create(&root.path().join("small.daymark")).unwrap();
    let initial = read(&mut owner);
    let id = Uuid::new_v4().to_string();
    for edit in [
        json!({"kind":"bad"}),
        json!({"kind":"capture","body":" \t\r\n"}),
        json!({"kind":"capture","body":"\u{85}"}),
        json!({"kind":"capture","body":"\u{feff}"}),
        json!({"kind":"capture","body":"a\0b"}),
        json!({"kind":"capture","body":"🗒".repeat(16385)}),
        json!({"kind":"capture","body":"a","originId":id}),
        json!({"kind":"capture","body":"a","originKind":"meeting"}),
        json!({"kind":"capture","body":"a","originKind":"topic","originId":id}),
        json!({"kind":"capture","body":"a","filename":"x"}),
    ] {
        assert_eq!(
            send(&mut owner, &inbox(&initial, edit)),
            Err("invalid_request")
        );
    }
    let missing = inbox(
        &initial,
        json!({"kind":"capture","body":"text","originKind":"task","originId":id}),
    );
    assert_eq!(send(&mut owner, &missing), Err("out_of_scope"));
    let mut unbound = inbox(&initial, json!({"kind":"capture","body":"text"}));
    unbound["edit"]
        .as_object_mut()
        .unwrap()
        .remove("repositoryId");
    assert_eq!(send(&mut owner, &unbound), Err("invalid_request"));
    assert_eq!(read(&mut owner), initial);
    let limit = inbox(&initial, json!({"kind":"capture","body":"🗒".repeat(16384)}));
    let large = send(&mut owner, &limit).unwrap();
    assert_eq!(item(&large)["body"], limit["edit"]["body"]);
    assert!(item(&large)["originId"].is_null());
}

/// Replacing a later edit with an inverse requires a conflict, even for an old filing shortcut.
#[test]
fn notes_use_original_text_and_checked_undo() {
    let root = tempfile::tempdir().unwrap();
    let mut owner = Owner::create(&root.path().join("note.daymark")).unwrap();
    let origin = meeting(&mut owner);
    let state = send(&mut owner, &capture(&origin)).unwrap();
    let filed = send(&mut owner, &file(&state, "note")).unwrap();
    let note = &filed["meetings"][1];
    assert_eq!(note["id"], item(&filed)["filedId"]);
    assert_eq!(item(&filed)["filedKind"], "meeting");
    assert_eq!(note["note"], item(&state)["body"]);
    assert_eq!(note["title"], "🗒️ Résumé");
    let event = &filed["workflows"]["timeline"]["events"][0];
    assert_eq!(event["action"], "inbox.file");
    assert_eq!(event["target"], note["id"]);
    let mut reverse = undo(&filed, 4);
    reverse["edit"]["repositoryId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(send(&mut owner, &reverse), Err("different_repository"));
    reverse["edit"]["repositoryId"] = filed["repositoryId"].clone();
    let pending = send(&mut owner, &reverse).unwrap();
    assert_eq!(pending["meetings"], origin["meetings"]);
    assert_eq!(item(&pending), item(&state));
    let second = send(&mut owner, &file(&pending, "note")).unwrap();
    let rename = command(
        &second,
        json!({"kind":"rename","meetingId":item(&second)["filedId"],"title":"Later"}),
    );
    let edited = send(&mut owner, &rename).unwrap();
    assert_eq!(
        send(&mut owner, &undo(&edited, 6)),
        Err("timeline_conflict")
    );
    assert_eq!(read(&mut owner), edited);
}

/// Library filings preserve byte-for-byte content while keeping the resource's separate ID.
#[test]
fn snippets_and_resource_origins_remain_navigable_after_reopen() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("snippet.daymark");
    let mut owner = Owner::create(&path).unwrap();
    let origin = meeting(&mut owner);
    let state = send(&mut owner, &capture(&origin)).unwrap();
    let submit = file(&state, "resource");
    let filed = send(&mut owner, &submit).unwrap();
    drop(owner);
    let mut owner = Owner::open(&path).unwrap();
    assert_eq!(read(&mut owner), filed);
    assert_eq!(send(&mut owner, &submit).unwrap(), filed);
    let snippet = &filed["workflows"]["resources"]["items"][0];
    assert_eq!(snippet["kind"], "snippet");
    assert_eq!(snippet["id"], item(&filed)["filedId"]);
    let bytes: Vec<u8> = owner
        .connection(false)
        .unwrap()
        .query_row(
            "SELECT bytes FROM resource JOIN resource_blob USING(hash) WHERE id=?",
            [snippet["id"].as_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(bytes, item(&state)["body"].as_str().unwrap().as_bytes());
    let capture = inbox(
        &filed,
        json!({"kind":"capture","body":"Check image","originKind":"resource","originId":snippet["id"]}),
    );
    let second = send(&mut owner, &capture).unwrap();
    let unfiled = second["workflows"]["inbox"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["filedId"].is_null())
        .unwrap();
    let mut follow = file(&second, "follow");
    follow["edit"]["id"] = unfiled["id"].clone();
    assert_eq!(send(&mut owner, &follow), Err("out_of_scope"));
    let restored = send(&mut owner, &undo(&second, 4)).unwrap();
    assert_eq!(restored["workflows"]["resources"]["items"], json!([]));
    assert_eq!(
        restored["workflows"]["inbox"]["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

/// A no-longer-available origin cannot silently turn a follow-up into unrelated work.
#[test]
fn deleted_source_and_missing_topic_allow_retry_as_an_independent_task() {
    let root = tempfile::tempdir().unwrap();
    let mut owner = Owner::create(&root.path().join("deleted.daymark")).unwrap();
    let origin = meeting(&mut owner);
    let state = send(&mut owner, &capture(&origin)).unwrap();
    let remove = command(
        &state,
        json!({"kind":"workflow","feature":"timeline",
        "edit":{"kind":"deleteMeeting","meetingId":item(&state)["originId"]}}),
    );
    let gone = send(&mut owner, &remove).unwrap();
    let mut missing = file(&gone, "task");
    missing["edit"]["topicId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(send(&mut owner, &missing), Err("out_of_scope"));
    assert_eq!(
        send(&mut owner, &file(&gone, "invalid")),
        Err("invalid_request")
    );
    assert_eq!(
        send(&mut owner, &file(&gone, "follow")),
        Err("out_of_scope")
    );
    assert_eq!(read(&mut owner), gone);
    let filed = send(&mut owner, &file(&gone, "task")).unwrap();
    let source = filed["tasks"][0]["id"].clone();
    assert_eq!(source, item(&filed)["filedId"]);
    assert_eq!(filed["links"], json!([]));
    let edit = inbox(
        &filed,
        json!({"kind":"capture","originKind":"task","originId":source,"body":"Related"}),
    );
    let next = send(&mut owner, &edit).unwrap();
    let pending = next["workflows"]["inbox"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["filedId"].is_null())
        .unwrap();
    let mut submit = file(&next, "follow");
    submit["edit"]["id"] = pending["id"].clone();
    let related = send(&mut owner, &submit).unwrap();
    let edge = &related["workflows"]["taskflow"]["edges"][0];
    assert_eq!(edge["taskId"], related["tasks"][1]["id"]);
    assert_eq!(edge["followsId"], source);
    assert!(edge["parentId"].is_null());
    let restored = send(&mut owner, &undo(&related, 7)).unwrap();
    assert_eq!(restored["workflows"]["inbox"], next["workflows"]["inbox"]);
    assert_eq!(restored["tasks"], next["tasks"]);
}

/// Compare only the live data, since each peer has its own delivery and review events.
fn same_result(owner: &mut Owner, expected: &Value) {
    let actual = read(owner);
    for key in ["links", "tasks", "occurrences", "meetings"] {
        assert_eq!(actual[key], expected[key]);
    }
    for key in ["resources", "inbox"] {
        assert_eq!(actual["workflows"][key], expected["workflows"][key]);
    }
}

/// A checked choice must replace both sides of a competing filing, including linked records.
fn conflicting_filings(local_kind: &str, remote_kind: &str, choice: &str) {
    use daymark_core::session::reconcile::{inbound, outbound, status};
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("local.daymark");
    let peer = root.path().join("peer.daymark");
    let late = root.path().join("late.daymark");
    let mut local = Owner::create(&path).unwrap();
    let origin = meeting(&mut local);
    let common = send(&mut local, &capture(&origin)).unwrap();
    drop(local);
    fs::copy(&path, &peer).unwrap();
    fs::copy(&path, &late).unwrap();
    let mut local = Owner::open(&path).unwrap();
    let mut remote = Owner::open(&peer).unwrap();
    let left = send(&mut local, &file(&common, local_kind)).unwrap();
    let right = send(&mut remote, &file(&common, remote_kind)).unwrap();
    let payload = outbound(&mut remote).unwrap();
    assert_eq!(inbound(&mut local, &payload).unwrap()["conflicts"], 1);
    same_result(&mut local, &left);
    let review = status(&mut local, root.path()).unwrap();
    let conflict = &review["conflicts"][0];
    assert_eq!(conflict["text"], false);
    assert_eq!(conflict["action"], "inbox.file");
    assert!(
        conflict["local"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["fields"]["id"] == item(&left)["filedId"])
    );
    drop(local);
    let mut host = Sessions::default();
    host.set_backup_folder(root.path().to_owned());
    host.dispatch("A", json!({"kind":"open"}), Choice::File(&path))
        .unwrap();
    let resolve = json!({"kind":"reconcile","command":{"kind":"resolve","expectedRevision":review["revision"],
        "id":conflict["id"],"choice":choice}});
    let accepted = host.dispatch("A", resolve, Choice::None).unwrap();
    assert_eq!(accepted["conflicts"], json!([]));
    host.close("A");
    let mut local = Owner::open(&path).unwrap();
    let expected = if choice == "remote" { &right } else { &left };
    same_result(&mut local, expected);
    let decision = outbound(&mut local).unwrap();
    let mut late = Owner::open(&late).unwrap();
    for receiver in [&mut remote, &mut late] {
        assert_eq!(inbound(receiver, &decision).unwrap()["conflicts"], 0);
        assert_eq!(inbound(receiver, &decision).unwrap()["received"], 0);
        same_result(receiver, expected);
    }
}

/// Different target kinds and identical-looking tasks still need one explicit owner.
#[test]
fn offline_competitors_converge_without_orphaned_destinations() {
    conflicting_filings("follow", "note", "remote");
    conflicting_filings("resource", "follow", "local");
    conflicting_filings("note", "resource", "remote");
    conflicting_filings("task", "task", "remote");
}
