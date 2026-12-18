//! A third device must review independent branches even when one peer forwards both together.

use daymark_core::{
    meetings,
    session::{
        Choice, Sessions,
        reconcile::{inbound, outbound, status},
    },
    storage::Owner,
};
use serde_json::{Value, json};
use std::{fs, path::Path};
use uuid::Uuid;

/// Save a synthetic command on its reviewed branch.
fn edit(owner: &mut Owner, revision: i64, mut command: Value) -> Value {
    command["version"] = json!(1);
    command["expectedRevision"] = json!(revision);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    meetings::execute(owner.connection(true).unwrap(), command).unwrap()
}

/// Create the common history, a fresh reply, and its independent structural competitor.
fn branches(root: &Path, delete: bool) -> (Owner, Owner) {
    let source = root.join("source.daymark");
    let mut local = Owner::create(&source).unwrap();
    let topic = edit(&mut local, 0, json!({"kind":"topic","title":"Synthetic"}));
    let state = edit(
        &mut local,
        1,
        json!({"kind":"agenda","edit":{"kind":"create",
        "topicId":topic["topicIds"][0],"title":"Draft","day":"2031-02-01","point":{"text":"Review?"}}}),
    );
    let meeting = &state["meetings"][0]["id"];
    let point = &state["points"][0]["id"];
    drop(local);
    for name in ["peer.daymark", "third.daymark", "late.daymark"] {
        fs::copy(&source, root.join(name)).unwrap();
    }
    let mut local = Owner::open(&source).unwrap();
    let mut peer = Owner::open(&root.join("peer.daymark")).unwrap();
    let structural = if delete {
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"deleteMeeting","meetingId":meeting}})
    } else {
        json!({"kind":"workflow","feature":"sessionbook","edit":{"kind":"postpone","meetingId":meeting,
            "create":{"title":"Follow up","day":"2031-02-02","topicId":topic["topicIds"][0]},
            "points":[{"pointId":point,"includeAnswered":false}]}})
    };
    edit(&mut local, 2, structural);
    edit(
        &mut peer,
        2,
        json!({"kind":"agenda","edit":{"kind":"reply","pointId":point,
        "meetingId":meeting,"text":"Peer answer"}}),
    );
    assert_eq!(
        inbound(&mut local, &outbound(&mut peer).unwrap()).unwrap()["conflicts"],
        1
    );
    let third = Owner::open(&root.join("third.daymark")).unwrap();
    (local, third)
}

/// Commit an explicit decision on the relay. The other devices must see the same resulting rows.
fn resolve(root: &Path, view: &Value) -> Owner {
    let mut host = Sessions::default();
    host.set_backup_folder(root.to_owned());
    let path = root.join("source.daymark");
    host.dispatch("A", json!({"kind":"open"}), Choice::File(&path))
        .unwrap();
    let action = json!({"kind":"reconcile","command":{"kind":"resolve","expectedRevision":view["revision"],
        "id":view["conflicts"][0]["id"],"choice":"remote"}});
    let result = host.dispatch("A", action, Choice::None).unwrap();
    assert_eq!(result["conflicts"], json!([]));
    host.close("A");
    Owner::open(&path).unwrap()
}

/// Read visible rows independently, after applying both peer edits and the checked decision.
fn read(owner: &mut Owner) -> Value {
    meetings::execute(
        owner.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap()
}

/// The sender's observed concurrency must survive relay, replay, and a delayed first download.
#[test]
fn structural_conflicts_survive_relay_in_both_review_states() {
    for delete in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (mut local, mut third) = branches(root, delete);
        let packet = outbound(&mut local).unwrap();
        let review = status(&mut local, root).unwrap();
        assert_eq!(inbound(&mut third, &packet).unwrap()["conflicts"], 1);
        assert_eq!(inbound(&mut third, &packet).unwrap()["received"], 0);
        assert_eq!(
            status(&mut third, root).unwrap()["conflicts"],
            review["conflicts"]
        );
        drop(local);
        let mut local = resolve(root, &review);
        let committed = outbound(&mut local).unwrap();
        let mut late = Owner::open(&root.join("late.daymark")).unwrap();
        for recipient in [&mut third, &mut late] {
            assert_eq!(inbound(recipient, &committed).unwrap()["conflicts"], 0);
            let state = read(recipient);
            assert_eq!(state["replies"][0]["text"], "Peer answer");
            assert_eq!(state["meetings"], read(&mut local)["meetings"]);
        }
    }
}

/// A relay cannot request review against an unknown, repeated or later change.
#[test]
fn invalid_competitor_evidence_cannot_advance_history() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (mut local, mut third) = branches(root, true);
    let mut body: Value = serde_json::from_slice(&outbound(&mut local).unwrap()).unwrap();
    let first = body["order"][0].clone();
    let last = body["order"][3].clone();
    let id = last.as_str().unwrap();
    for invalid in [
        json!([]),
        json!([first, first]),
        json!([last]),
        json!([Uuid::new_v4().to_string()]),
    ] {
        body["held"][id] = invalid;
        assert_eq!(
            inbound(&mut third, &serde_json::to_vec(&body).unwrap()),
            Err("sync_invalid")
        );
    }
    assert_eq!(read(&mut third)["revision"], 2);
}
