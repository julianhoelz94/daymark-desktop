//! Offline, synthetic peer deliveries through the same checked owner API as both providers.
use daymark_core::{
    meetings::execute,
    session::{Choice, Sessions, reconcile::*},
    storage::Owner,
};
use serde_json::{Value, json};
use std::fs;
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Read a live projection.
fn read(owner: &mut Owner) -> Value {
    execute(
        owner.connection(false).unwrap(),
        json!({"version":1,"kind":"read"}),
    )
    .unwrap()
}

/// Commit a real native command with a fresh retry identity.
fn edit(owner: &mut Owner, mut body: Value) -> Value {
    body["version"] = json!(1);
    body["expectedRevision"] = read(owner)["revision"].clone();
    body["mutationId"] = json!(Uuid::new_v4().to_string());
    execute(owner.connection(true).unwrap(), body).unwrap()
}

/// Fork a closed, disposable repository after establishing a common baseline.
fn peers() -> (TempDir, Owner, Owner, Value) {
    let dir = tempdir().unwrap();
    let a = dir.path().join("left.daymark");
    let b = dir.path().join("right.daymark");
    let mut repo = Owner::create(&a).unwrap();
    let initial = edit(&mut repo, json!({"kind":"topic","title":"Studio"}));
    let topic = &initial["topics"][0]["id"];
    let draft = edit(
        &mut repo,
        json!({"kind":"agenda","edit":{"kind":"create","topicId":topic,"title":"Review","day":"2028-01-31","point":{"text":"Cover?"}}}),
    );
    edit(
        &mut repo,
        json!({"kind":"agenda","edit":{"kind":"note","meetingId":draft["meetings"][0]["id"],"text":"North\nSouth"}}),
    );
    let saved = edit(
        &mut repo,
        json!({"kind":"task","topicId":topic,"action":{"title":"Cover","planned":["2028-01-31"],"due":"2028-02-02"}}),
    );
    drop(repo);
    fs::copy(&a, &b).unwrap();
    (
        dir,
        Owner::open(&a).unwrap(),
        Owner::open(&b).unwrap(),
        saved,
    )
}

/// Public agenda edits.
fn note(owner: &mut Owner, saved: &Value, body: &str) {
    edit(
        owner,
        json!({"kind":"agenda","edit":{"kind":"note","meetingId":saved["meetings"][0]["id"],"text":body}}),
    );
}

/// Append a fresh reply under the same point.
fn reply(owner: &mut Owner, saved: &Value, body: &str) {
    edit(
        owner,
        json!({"kind":"agenda","edit":{"kind":"reply","pointId":saved["points"][0]["id"],"meetingId":saved["meetings"][0]["id"],"text":body}}),
    );
}

/// Move an exact assignment.
fn move_to(owner: &mut Owner, saved: &Value, day: &str) {
    edit(
        owner,
        json!({"kind":"move","occurrenceId":saved["occurrences"][0]["id"],"taskId":saved["tasks"][0]["id"],"from":"2028-01-31","to":day}),
    );
}

/// Planner edits target one stable occurrence.
fn week(owner: &mut Owner, saved: &Value, field: &str, body: &str) {
    edit(
        owner,
        json!({"kind":"week","edit":{"field":field,"occurrenceId":saved["occurrences"][0]["id"],"taskId":saved["tasks"][0]["id"],"value":body}}),
    );
}

/// Simulate independent transport order while keeping the original dependency manifest.
fn shuffled(owner: &mut Owner) -> Vec<u8> {
    let mut packet: Value = serde_json::from_slice(&outbound(owner).unwrap()).unwrap();
    let changes = packet["changes"].as_array_mut().unwrap();
    changes.reverse();
    let seed = Uuid::new_v4().as_u128() % changes.len() as u128;
    changes.rotate_right(seed as usize);
    serde_json::to_vec(&packet).unwrap()
}

/// Compatible text, new replies on both sides, a move and a deadline all commute.
#[test]
fn independent_changes_and_repeated_delivery() {
    let (_dir, mut a, mut b, saved) = peers();
    note(&mut a, &saved, "Harbour\nSouth");
    note(&mut b, &saved, "North\nPier");
    reply(&mut a, &saved, "First device");
    reply(&mut b, &saved, "Second device");
    move_to(&mut b, &saved, "2028-02-10");
    week(&mut a, &saved, "deadline", "2028-02-12");
    let incoming = shuffled(&mut b);
    assert_eq!(
        inbound(&mut a, &incoming),
        Ok(json!({"received":3,"conflicts":0}))
    );
    for _ in 0..3 {
        assert_eq!(inbound(&mut a, &incoming).unwrap()["received"], 0);
        assert_eq!(inbound(&mut b, &shuffled(&mut a)).unwrap()["conflicts"], 0);
    }
    let left = read(&mut a);
    let right = read(&mut b);
    for key in ["revision", "meetings", "replies", "occurrences"] {
        assert_eq!(left[key], right[key]);
    }
    assert_eq!(left["replies"].as_array().unwrap().len(), 2);
    assert_eq!(left["meetings"][0]["note"], "Harbour\nPier");
    assert_eq!(left["occurrences"][0]["planned"], json!(["2028-02-10"]));
    assert_eq!(left["occurrences"][0]["due"], "2028-02-12");
}

/// Reopen through the window API for status and stale review checks.
fn session(dir: &TempDir) -> Sessions {
    let mut app = Sessions::default();
    app.set_backup_folder(dir.path().to_owned());
    app.dispatch(
        "main",
        json!({"kind":"open"}),
        Choice::File(&dir.path().join("left.daymark")),
    )
    .unwrap();
    app
}

/// Window commands never supply data to be written directly.
fn review(app: &mut Sessions, command: Value) -> daymark_core::Result<Value> {
    app.dispatch(
        "main",
        json!({"kind":"reconcile","command":command}),
        Choice::None,
    )
}

/// An independent reply can pass pending decisions. Later choices survive restart and travel back.
#[test]
fn persisted_comparison_and_safe_resolution() {
    let (dir, mut a, mut b, saved) = peers();
    for (peer, title, deadline, planned, minutes) in [
        (&mut a, "Morning", "2028-02-03", "2028-02-07", 420),
        (&mut b, "Evening", "2028-02-04", "2028-02-08", 450),
    ] {
        note(peer, &saved, title);
        week(peer, &saved, "deadline", deadline);
        move_to(peer, &saved, planned);
        edit(
            peer,
            json!({"kind":"workflow","feature":"timebook","edit":{"kind":"report","day":"2028-01-31","minutes":minutes}}),
        );
    }
    reply(&mut b, &saved, "Unrelated");
    assert_eq!(inbound(&mut a, &shuffled(&mut b)).unwrap()["conflicts"], 4);
    let saved = status(&mut a, dir.path()).unwrap();
    assert_eq!(saved["conflicts"][0]["text"], true);
    assert_eq!(saved["received"][0]["action"], "agenda.reply");
    assert_eq!(read(&mut a)["replies"][0]["text"], "Unrelated");
    assert_eq!(inbound(&mut b, &shuffled(&mut a)).unwrap()["conflicts"], 4);
    drop(a);
    let mut app = session(&dir);
    let mut view = review(&mut app, json!({"kind":"status"})).unwrap();
    assert_eq!(view["conflicts"], saved["conflicts"]);
    assert_eq!(
        review(&mut app, json!({"kind":"status","spoof":true})),
        Err("invalid_request")
    );
    for choice in ["both", "remote", "local", "remote"] {
        let proposal = json!({"kind":"resolve","expectedRevision":view["revision"],"id":view["conflicts"][0]["id"],"choice":choice});
        view = review(&mut app, proposal.clone()).unwrap();
        assert_eq!(review(&mut app, proposal), Err("stale_revision"));
    }
    assert_eq!(view["conflicts"], json!([]));
    drop(app);
    let mut a = Owner::open(&dir.path().join("left.daymark")).unwrap();
    assert_eq!(inbound(&mut b, &shuffled(&mut a)).unwrap()["conflicts"], 0);
    let left = read(&mut a);
    let right = read(&mut b);
    assert_eq!(left["meetings"][0]["note"], "Morning\n\nEvening");
    assert_eq!(left["occurrences"][0]["due"], "2028-02-04");
    assert_eq!(left["occurrences"][0]["planned"], json!(["2028-02-07"]));
    assert_eq!(left["workflows"]["timebook"]["hours"]["2028-01-31"], 450);
    for key in ["revision", "meetings", "replies", "occurrences"] {
        assert_eq!(left[key], right[key]);
    }
    assert_eq!(right["workflows"]["timebook"]["hours"]["2028-01-31"], 450);
}

/// Exact acknowledgements cannot discharge later commits or an unrelated connection.
#[test]
fn device_state_and_connection_switch() {
    let (dir, mut a, mut b, saved) = peers();
    let root = dir.path();
    let method = "webdav";
    assert_eq!(baseline(&mut a, root).unwrap(), (false, vec![]));
    assert_eq!(status(&mut a, root).unwrap()["provider"], Value::Null);
    assert_eq!(pair(&mut a, root, "unknown", "a"), Err("invalid_request"));
    pair(&mut a, root, method, "a").unwrap();
    active(&mut a, root, method, "a").unwrap();
    assert_eq!(active(&mut a, root, method, "b"), Err("sync_identity"));
    assert_eq!(pair(&mut a, root, "hosted", "b"), Err("sync_active"));
    let first = outbound(&mut a).unwrap();
    reply(&mut a, &saved, "Pending");
    failed(&mut a, root, method, "offline").unwrap();
    assert_eq!(
        failed(&mut a, root, method, "https://secret"),
        Err("sync_invalid")
    );
    assert_eq!(status(&mut a, root).unwrap()["error"], "offline");
    acknowledge(&mut a, root, method, &first).unwrap();
    let state = status(&mut a, root).unwrap();
    assert_eq!(state["upload"], 1);
    assert_eq!(state["error"], Value::Null);
    assert_eq!(
        baseline(&mut a, root).unwrap().1.len(),
        ids(&first).unwrap().len()
    );
    assert_eq!(status(&mut b, root).unwrap()["provider"], Value::Null);
    disconnect(&mut a, root, method).unwrap();
    assert_eq!(
        failed(&mut a, root, method, "offline"),
        Err("sync_disconnected")
    );
    assert_eq!(pair(&mut a, root, "hosted", "b"), Err("sync_pending"));
    pair(&mut a, root, method, "a").unwrap();
    let all = outbound(&mut a).unwrap();
    acknowledge(&mut a, root, method, &all).unwrap();
    assert_eq!(
        acknowledge(&mut a, root, method, &first),
        Err("sync_missing_base")
    );
    disconnect(&mut a, root, method).unwrap();
    assert!(switching(&mut a, root, "hosted", "b").unwrap());
    pair(&mut a, root, "hosted", "b").unwrap();
    assert_eq!(status(&mut a, root).unwrap()["upload"], 5);
    downloads(&a, root, "hosted", 2, &Default::default()).unwrap();
    assert_eq!(status(&mut a, root).unwrap()["download"], 2);
    acknowledge(&mut a, root, "hosted", &all).unwrap();
    assert_eq!(status(&mut a, root).unwrap()["download"], 0);
}

/// Reject corrupt attachments before a link, wrong branches and partial unknown deliveries.
#[test]
fn reject_tampering_and_missing_actions() {
    let (_dir, mut a, mut b, saved) = peers();
    week(
        &mut a,
        &saved,
        "attach",
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    );
    let all = outbound(&mut a).unwrap();
    let packet: Value = serde_json::from_slice(&all).unwrap();
    for key in ["repository", "history", "protocol", "prefix"] {
        let mut bad = packet.clone();
        bad[key] = match key {
            "protocol" => json!(2),
            "prefix" => json!(["other"]),
            _ => json!(Uuid::new_v4().to_string()),
        };
        assert_eq!(
            inbound(&mut b, &serde_json::to_vec(&bad).unwrap()),
            Err("sync_identity")
        );
    }
    let mut bad = packet.clone();
    bad["changes"].as_array_mut().unwrap().pop();
    assert_eq!(
        inbound(&mut b, &serde_json::to_vec(&bad).unwrap()),
        Err("sync_missing_base")
    );
    let mut bad = packet.clone();
    *bad["blobs"]
        .as_object_mut()
        .unwrap()
        .values_mut()
        .next()
        .unwrap() = json!("AA==");
    assert_eq!(
        inbound(&mut b, &serde_json::to_vec(&bad).unwrap()),
        Err("sync_invalid")
    );
    let mut bad = packet.clone();
    bad["changes"][4]["rows"][0]["table"] = json!("repository");
    assert_eq!(
        inbound(&mut b, &serde_json::to_vec(&bad).unwrap()),
        Err("sync_invalid")
    );
    assert_eq!(read(&mut b)["images"], json!([]));
    let mut subset = packet.clone();
    subset["changes"] = json!([packet["changes"][4]]);
    inbound(&mut b, &serde_json::to_vec(&subset).unwrap()).unwrap();
    assert_eq!(read(&mut b)["images"], read(&mut a)["images"]);
    assert_eq!(inbound(&mut b, &all).unwrap()["received"], 0);
}

/// Generate one stable successor across duplicate offline completion and preserve A5 assignments.
#[test]
fn repeating_instance_identity_and_placements() {
    let (_dir, mut a, mut b, saved) = peers();
    let id = &saved["occurrences"][0]["id"];
    edit(
        &mut a,
        json!({"kind":"workflow","feature":"taskflow","edit":{"kind":"start","occurrenceId":id,"today":"2028-01-31",
        "rule":{"frequency":"daily","interval":1,"start":"2028-01-31","weekdays":[],"stop":null,"missed":"one"}}}),
    );
    inbound(&mut b, &outbound(&mut a).unwrap()).unwrap();
    for peer in [&mut a, &mut b] {
        edit(
            peer,
            json!({"kind":"workflow","feature":"taskflow","edit":{"kind":"transition","today":"2028-01-31","occurrenceId":id,"target":"completed","reviewed":[]}}),
        );
        move_to(peer, &saved, "2028-02-01");
    }
    assert_eq!(inbound(&mut a, &shuffled(&mut b)).unwrap()["conflicts"], 0);
    assert_eq!(inbound(&mut b, &shuffled(&mut a)).unwrap()["conflicts"], 0);
    let left = read(&mut a);
    assert_eq!(left["occurrences"], read(&mut b)["occurrences"]);
    assert_eq!(left["occurrences"].as_array().unwrap().len(), 2);
    for occurrence in left["occurrences"].as_array().unwrap() {
        assert_eq!(occurrence["planned"], json!(["2028-02-01"]));
    }
}

/// Resolve a cross-table collision, confirming that both the withdrawn and accepted rows travel.
fn structural_review(dir: &TempDir, mut a: Owner, mut b: Owner, choice: &str) -> (Value, Value) {
    assert_eq!(
        inbound(&mut a, &outbound(&mut b).unwrap()).unwrap()["conflicts"],
        1
    );
    assert_eq!(
        inbound(&mut b, &outbound(&mut a).unwrap()).unwrap()["conflicts"],
        1
    );
    drop(a);
    let mut app = session(dir);
    let view = review(&mut app, json!({"kind":"status"})).unwrap();
    let decision = json!({"kind":"resolve","expectedRevision":view["revision"],"id":view["conflicts"][0]["id"],"choice":choice});
    assert_eq!(review(&mut app, decision).unwrap()["conflicts"], json!([]));
    drop(app);
    let mut a = Owner::open(&dir.path().join("left.daymark")).unwrap();
    assert_eq!(
        inbound(&mut b, &outbound(&mut a).unwrap()).unwrap()["conflicts"],
        0
    );
    (read(&mut a), read(&mut b))
}

/// Delete versus edit and carryover versus a fresh reply cannot silently coexist.
#[test]
fn structural_edits() {
    for kind in ["delete", "postpone"] {
        let (dir, mut a, mut b, saved) = peers();
        let meeting = &saved["meetings"][0]["id"];
        if kind == "delete" {
            edit(
                &mut a,
                json!({"kind":"workflow","feature":"timeline","edit":{"kind":"deleteMeeting","meetingId":meeting}}),
            );
        } else {
            edit(
                &mut a,
                json!({"kind":"workflow","feature":"sessionbook","edit":{"kind":"postpone","meetingId":meeting,
                "create":{"title":"Follow up","day":"2028-02-02","topicId":saved["topicIds"][0]},
                "points":[{"pointId":saved["points"][0]["id"],"includeAnswered":false}]}}),
            );
        }
        reply(&mut b, &saved, "Fresh reply");
        let (left, right) = structural_review(&dir, a, b, "remote");
        assert_eq!(left["replies"][0]["text"], "Fresh reply");
        assert_eq!(left["meetings"], saved["meetings"]);
        for key in ["points", "meetings", "replies"] {
            assert_eq!(left[key], right[key]);
        }
    }
}

/// Ending and advancing the same series includes the proposed successor in review.
#[test]
fn series_end_conflict() {
    let (dir, mut a, mut b, saved) = peers();
    let id = &saved["occurrences"][0]["id"];
    edit(
        &mut a,
        json!({"kind":"workflow","feature":"taskflow","edit":{"kind":"start","occurrenceId":id,"today":"2028-01-31",
        "rule":{"frequency":"daily","interval":1,"start":"2028-01-31","weekdays":[],"stop":null,"missed":"one"}}}),
    );
    inbound(&mut b, &outbound(&mut a).unwrap()).unwrap();
    edit(
        &mut a,
        json!({"kind":"workflow","feature":"taskflow","edit":{"kind":"transition","today":"2028-01-31","occurrenceId":id,"target":"not_relevant","scope":"series","reviewed":[]}}),
    );
    edit(
        &mut b,
        json!({"kind":"workflow","feature":"taskflow","edit":{"kind":"transition","today":"2028-01-31","occurrenceId":id,"target":"completed","reviewed":[]}}),
    );
    let (left, right) = structural_review(&dir, a, b, "local");
    assert_eq!(left["occurrences"].as_array().unwrap().len(), 1);
    assert_eq!(left["occurrences"], right["occurrences"]);
    assert_eq!(
        left["workflows"]["taskflow"],
        right["workflows"]["taskflow"]
    );
}

/// Only exact assignments collapse. Independently added days commute with a move and with undo.
#[test]
fn additive_plans_and_same_total() {
    let (_dir, mut a, mut b, saved) = peers();
    week(&mut a, &saved, "plan", "2028-02-01");
    move_to(&mut b, &saved, "2028-02-03");
    for peer in [&mut a, &mut b] {
        edit(
            peer,
            json!({"kind":"workflow","feature":"timebook","edit":{"kind":"report","day":"2028-02-01","minutes":360}}),
        );
    }
    assert_eq!(inbound(&mut a, &shuffled(&mut b)).unwrap()["conflicts"], 0);
    assert_eq!(inbound(&mut b, &shuffled(&mut a)).unwrap()["conflicts"], 0);
    let merged = read(&mut a);
    assert_eq!(
        merged["occurrences"][0]["planned"],
        json!(["2028-02-01", "2028-02-03"])
    );
    assert_eq!(merged["occurrences"], read(&mut b)["occurrences"]);
    assert_eq!(merged["workflows"]["timebook"]["hours"]["2028-02-01"], 360);
    let added = edit(&mut a, json!({"kind":"topic","title":"Print"}));
    inbound(&mut b, &shuffled(&mut a)).unwrap();
    edit(
        &mut a,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"undo","revision":added["revision"]}}),
    );
    inbound(&mut b, &shuffled(&mut a)).unwrap();
    assert_eq!(read(&mut b)["topics"], saved["topics"]);
}

/// Never apply a checked remote decision over a subsequent local field change.
#[test]
fn later_edit_survives_resolution() {
    let (dir, mut a, mut b, saved) = peers();
    week(&mut a, &saved, "deadline", "2028-02-03");
    week(&mut b, &saved, "deadline", "2028-02-04");
    drop(a);
    let mut app = session(&dir);
    assert_eq!(
        app.receive("main", &shuffled(&mut b)).unwrap()["conflicts"],
        1
    );
    let view = review(&mut app, json!({"kind":"status"})).unwrap();
    let mut proposal = json!({"kind":"resolve","expectedRevision":view["revision"],"id":view["conflicts"][0]["id"],"choice":"both"});
    assert_eq!(review(&mut app, proposal.clone()), Err("invalid_request"));
    proposal["choice"] = json!("local");
    review(&mut app, proposal).unwrap();
    drop(app);
    let mut a = Owner::open(&dir.path().join("left.daymark")).unwrap();
    week(&mut b, &saved, "deadline", "2028-03-15");
    assert_ne!(
        inbound(&mut b, &outbound(&mut a).unwrap()).unwrap()["conflicts"],
        0
    );
    assert_eq!(read(&mut b)["occurrences"][0]["due"], "2028-03-15");
}

/// Local restore to an earlier revision must not silently proceed with an advanced confirmation.
#[test]
fn restored_history_guard() {
    let (dir, mut a, b, saved) = peers();
    let root = dir.path();
    pair(&mut a, root, "webdav", "first").unwrap();
    reply(&mut a, &saved, "Newer");
    let all = outbound(&mut a).unwrap();
    acknowledge(&mut a, root, "webdav", &all).unwrap();
    drop(a);
    drop(b);
    fs::copy(root.join("right.daymark"), root.join("left.daymark")).unwrap();
    let mut restored = Owner::open(&root.join("left.daymark")).unwrap();
    assert_eq!(
        status(&mut restored, root).unwrap()["error"],
        "sync_missing_base"
    );
    assert_eq!(
        active(&mut restored, root, "webdav", "first"),
        Err("sync_missing_base")
    );
    disconnect(&mut restored, root, "webdav").unwrap();
    assert_eq!(
        switching(&mut restored, root, "hosted", "second"),
        Err("sync_missing_base")
    );
}

/// A checked designation leaves one reminder device and immutable earlier review evidence.
#[test]
fn competing_reminder_devices() {
    let (dir, mut a, mut b, _) = peers();
    for (peer, mode) in [(&mut a, "evening"), (&mut b, "morning")] {
        edit(
            peer,
            json!({"kind":"workflow","feature":"timebook","edit":{"kind":"remind","mode":mode}}),
        );
    }
    structural_review(&dir, a, b, "remote");
    for name in ["left.daymark", "right.daymark"] {
        let mut owner = Owner::open(&dir.path().join(name)).unwrap();
        let db = owner.connection(false).unwrap();
        let active: (i64, String) = db
            .query_row("SELECT count(*),min(mode) FROM hours_reminder", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(active, (1, "morning".to_owned()));
        let original: i64 = db
            .query_row(
                "SELECT count(*) FROM mutation_receipt WHERE json_type(result,'$.blocked')='array'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(original, 1);
        assert_eq!(
            status(&mut owner, dir.path()).unwrap()["conflicts"],
            json!([])
        );
    }
}

/// Remote removal markers retain identity even when a local change shifts their revision.
#[test]
fn remote_marker_and_explicit_restore() {
    let (_dir, mut a, mut b, saved) = peers();
    let removed = edit(
        &mut a,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"deleteMeeting","meetingId":saved["meetings"][0]["id"]}}),
    );
    edit(&mut b, json!({"kind":"topic","title":"Elsewhere"}));
    inbound(&mut b, &outbound(&mut a).unwrap()).unwrap();
    assert_eq!(read(&mut b)["meetings"], json!([]));
    edit(
        &mut a,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"undo","revision":removed["revision"]}}),
    );
    assert_eq!(
        inbound(&mut b, &outbound(&mut a).unwrap()).unwrap()["conflicts"],
        0
    );
    assert_eq!(read(&mut b)["meetings"], saved["meetings"]);
}

/// A removed task still owns its occurrence and planned days. A removed meeting
/// still owns its questions. None of those edits should disappear inside the bin.
#[test]
fn concurrent_removals_hold_related_edits_only() {
    let (dir, mut a, mut b, saved) = peers();
    let meeting = &saved["meetings"][0]["id"];
    edit(
        &mut a,
        json!({"kind":"week","edit":{"taskId":saved["tasks"][0]["id"],"occurrenceId":saved["occurrences"][0]["id"],"field":"delete","value":true}}),
    );
    edit(
        &mut a,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"deleteMeeting","meetingId":meeting}}),
    );
    move_to(&mut b, &saved, "2028-02-04");
    week(&mut b, &saved, "deadline", "2028-02-06");
    note(&mut b, &saved, "Choose an image");
    edit(
        &mut b,
        json!({"kind":"agenda","edit":{"kind":"point","meetingId":meeting,"text":"Which format?"}}),
    );
    edit(&mut b, json!({"kind":"topic","title":"Print"}));
    assert_eq!(
        inbound(&mut a, &shuffled(&mut b)).unwrap(),
        json!({"received":5,"conflicts":4})
    );
    let held = status(&mut a, dir.path()).unwrap();
    assert_eq!(held["conflicts"].as_array().unwrap().len(), 4);
    let live = read(&mut a);
    assert_eq!(live["meetings"], json!([]));
    assert_eq!(live["topics"][1]["title"], "Print");
}

/// A third copy with the reviewer's original draft can review the incoming
/// version on its own and then accept the checked combined version.
#[test]
fn combined_draft_reaches_a_third_copy() {
    let (dir, mut a, mut b, saved) = peers();
    note(&mut a, &saved, "First draft");
    note(&mut b, &saved, "Second draft");
    drop(a);
    let third = dir.path().join("third.daymark");
    let source = dir.path().join("left.daymark");
    fs::copy(&source, &third).unwrap();
    let mut copy = Owner::open(&third).unwrap();
    let mut original = Owner::open(&source).unwrap();
    inbound(&mut original, &shuffled(&mut b)).unwrap();
    inbound(&mut copy, &shuffled(&mut original)).unwrap();
    let pending = status(&mut copy, dir.path()).unwrap();
    assert_eq!(pending["conflicts"][0]["text"], true);
    assert_eq!(read(&mut copy)["meetings"][0]["note"], "First draft");
    drop(original);
    let mut app = session(&dir);
    let view = review(&mut app, json!({"kind":"status"})).unwrap();
    let decision = json!({"kind":"resolve","expectedRevision":view["revision"],"id":view["conflicts"][0]["id"],"choice":"both"});
    assert_eq!(review(&mut app, decision).unwrap()["conflicts"], json!([]));
    drop(app);
    let mut resolved = Owner::open(&source).unwrap();
    let stream = shuffled(&mut resolved);
    assert_eq!(inbound(&mut copy, &stream).unwrap()["conflicts"], 0);
    assert_eq!(
        read(&mut copy)["meetings"][0]["note"],
        "First draft\n\nSecond draft"
    );
    assert_eq!(inbound(&mut copy, &stream).unwrap()["received"], 0);
}

/// Fork immediately after generation, then remove the complete unchanged batch
/// on the right while the left device remains offline.
fn cleaned_copy() -> (TempDir, Owner, Owner, Value) {
    let dir = tempdir().unwrap();
    let right = dir.path().join("right.daymark");
    let left = dir.path().join("left.daymark");
    let mut host = Sessions::default();
    host.set_backup_folder(dir.path().to_owned());
    host.dispatch("main", json!({"kind":"create"}), Choice::File(&right))
        .unwrap();
    let health = |app: &mut Sessions, command: Value| {
        app.dispatch(
            "main",
            json!({"kind":"health","command":command}),
            Choice::None,
        )
        .unwrap()
    };
    let plan = health(
        &mut host,
        json!({"kind":"generate","revision":0,"anchor":"2031-02-13"}),
    );
    let approve = |plan: &Value| json!({"kind":"apply","token":plan["token"],"acknowledged":true});
    let batch = health(&mut host, approve(&plan));
    host.close("main");
    fs::copy(&right, &left).unwrap();
    let saved = host
        .dispatch("main", json!({"kind":"open"}), Choice::File(&right))
        .unwrap();
    let removal = health(
        &mut host,
        json!({"kind":"remove","revision":1,"batch":batch["batch"]}),
    );
    health(&mut host, approve(&removal));
    host.close("main");
    (
        dir,
        Owner::open(&left).unwrap(),
        Owner::open(&right).unwrap(),
        saved,
    )
}

/// Keep the edited branch after a genuine conflict. The decision must restore
/// fixture parents before their assignments and all additional user references.
#[test]
fn selective_removal_preserves_offline_references_in_both_orders() {
    let (dir, mut left, mut right, saved) = cleaned_copy();
    let occurrence = &saved["occurrences"][0];
    let task = &occurrence["taskId"];
    let goal = edit(
        &mut left,
        json!({"kind":"workflow","feature":"views","edit":{"kind":"create","title":"Print"}}),
    );
    let goal_id = &goal["workflows"]["views"]["goals"][0]["id"];
    edit(
        &mut left,
        json!({"kind":"workflow","feature":"views","edit":{"kind":"link","goalId":goal_id,"taskId":task,"linked":true}}),
    );
    edit(
        &mut left,
        json!({"kind":"workflow","feature":"views","edit":{"kind":"estimate","taskId":task,"minutes":45}}),
    );
    for action in ["start", "stop"] {
        edit(
            &mut left,
            json!({"kind":"workflow","feature":"timebook","edit":{"kind":action,"occurrenceId":occurrence["id"]}}),
        );
    }
    let before = read(&mut left);
    let work = shuffled(&mut left);
    let cleanup = shuffled(&mut right);
    assert_eq!(inbound(&mut left, &cleanup).unwrap()["conflicts"], 1);
    assert_eq!(inbound(&mut right, &work).unwrap()["conflicts"], 4);
    assert_eq!(
        read(&mut left)["workflows"]["views"],
        before["workflows"]["views"]
    );
    assert_eq!(
        read(&mut left)["workflows"]["timebook"]["recent"],
        json!([occurrence["id"]])
    );
    assert_eq!(read(&mut right)["tasks"], json!([]));
    drop(left);
    let mut app = session(&dir);
    let view = review(&mut app, json!({"kind":"status"})).unwrap();
    let local = &view["conflicts"][0]["local"];
    for name in ["goal_task", "task_estimate", "focus_session"] {
        assert!(
            local
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["table"] == name)
        );
    }
    let choice = json!({"kind":"resolve","expectedRevision":view["revision"],"id":view["conflicts"][0]["id"],"choice":"local"});
    assert_eq!(review(&mut app, choice).unwrap()["conflicts"], json!([]));
    drop(app);
    let mut left = Owner::open(&dir.path().join("left.daymark")).unwrap();
    assert_eq!(
        inbound(&mut right, &shuffled(&mut left)).unwrap()["conflicts"],
        0
    );
    let result = read(&mut right);
    assert_eq!(result["workflows"]["views"], before["workflows"]["views"]);
    // Focus history is portable but each desktop's recent list is device-specific.
    let recorded: String = right
        .connection(false)
        .unwrap()
        .query_row(
            "SELECT occurrence_id FROM focus_session WHERE stopped IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(occurrence["id"], recorded);
    let restored = result["occurrences"].as_array().unwrap();
    assert_eq!(restored.len(), 2);
    for expected in before["occurrences"].as_array().unwrap() {
        assert!(restored.contains(expected));
    }
}

/// A later reference is outside the original reviewed group. Even an explicit
/// removal decision cannot cascade into an unlisted user record.
#[test]
fn selective_removal_rejects_late_unreviewed_cascades() {
    let (dir, mut left, mut right, saved) = cleaned_copy();
    note(&mut left, &saved, "Keep this meeting");
    assert_eq!(
        inbound(&mut left, &shuffled(&mut right)).unwrap()["conflicts"],
        1
    );
    let task = &saved["tasks"][0]["id"];
    edit(
        &mut left,
        json!({"kind":"workflow","feature":"views","edit":{"kind":"estimate","taskId":task,"minutes":90}}),
    );
    drop(left);
    let mut app = session(&dir);
    let view = review(&mut app, json!({"kind":"status"})).unwrap();
    let choice = json!({"kind":"resolve","expectedRevision":view["revision"],"id":view["conflicts"][0]["id"],"choice":"remote"});
    assert_eq!(review(&mut app, choice), Err("sync_missing_base"));
    let live = app
        .dispatch("main", json!({"kind":"current"}), Choice::None)
        .unwrap();
    assert_eq!(live["revision"], view["revision"]);
    assert_eq!(
        live["workflows"]["views"]["estimates"][task.as_str().unwrap()],
        90
    );
}

/// Matching titles must not abort a packet or cause later actions to target the wrong topic.
#[test]
fn same_name_offline_topics_retain_ownership_and_can_be_renamed_after_restart() {
    let (dir, mut a, mut b, saved) = peers();
    let left = edit(&mut a, json!({"kind":"topic","title":"Print  desk"}));
    let right = edit(&mut b, json!({"kind":"topic","title":"PRINT desk"}));
    let first = &left["topicIds"][1];
    let second = &right["topicIds"][1];
    let literal = format!("{} · Print desk", &first.as_str().unwrap()[..8]);
    edit(&mut a, json!({"kind":"topic","title":literal}));
    for (peer, id, label) in [(&mut a, first, "North"), (&mut b, second, "South")] {
        edit(
            peer,
            json!({"kind":"task","topicId":id,"action":{"title":label,"planned":[]}}),
        );
    }
    move_to(&mut b, &saved, "2028-02-11");
    let from_a = shuffled(&mut a);
    let from_b = shuffled(&mut b);
    assert_eq!(inbound(&mut a, &from_b).unwrap()["conflicts"], 0);
    assert_eq!(inbound(&mut b, &from_a).unwrap()["conflicts"], 0);
    drop((a, b));
    let mut a = Owner::open(&dir.path().join("left.daymark")).unwrap();
    let mut b = Owner::open(&dir.path().join("right.daymark")).unwrap();
    let left = read(&mut a);
    let right = read(&mut b);
    assert_eq!(left["topics"], right["topics"]);
    assert_eq!(left["topicIds"], right["topicIds"]);
    assert_eq!(left["topics"][3]["title"], literal);
    for records in [&left, &right] {
        assert_eq!(records["occurrences"][0]["planned"], json!(["2028-02-11"]));
        for (id, name, label) in [
            (first, "Print  desk", "North"),
            (second, "PRINT desk", "South"),
        ] {
            let topic = records["topics"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["id"] == *id)
                .unwrap();
            assert_eq!(topic["originalTitle"], name);
            assert!(
                topic["title"]
                    .as_str()
                    .unwrap()
                    .contains(&id.as_str().unwrap()[..8])
            );
            let task = records["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["title"] == label)
                .unwrap();
            assert_eq!(&task["topicId"], id);
        }
    }
    edit(
        &mut a,
        json!({"kind":"manageTopic","edit":{"topicId":first,"field":"color","value":"#001122"}}),
    );
    assert_eq!(inbound(&mut b, &shuffled(&mut a)).unwrap()["conflicts"], 0);
    let renamed = edit(
        &mut b,
        json!({"kind":"manageTopic","edit":{"topicId":second,"field":"title","value":"Press"}}),
    );
    let latest = shuffled(&mut b);
    assert_eq!(inbound(&mut a, &latest).unwrap()["conflicts"], 0);
    assert_eq!(inbound(&mut a, &latest).unwrap()["received"], 0);
    let actual = read(&mut a);
    assert_eq!(actual["topics"], renamed["topics"]);
    let topics = actual["topics"].as_array().unwrap();
    assert!(topics.iter().all(|t| t.get("originalTitle").is_none()));
    assert!(
        topics
            .iter()
            .any(|t| t["id"] == *first && t["title"] == "Print  desk")
    );
    assert!(
        topics
            .iter()
            .any(|t| t["id"] == *second && t["title"] == "Press")
    );
}
