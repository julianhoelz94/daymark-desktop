//! Independent recovery must preserve unresolved user work while detaching ordinary retry state.

use daymark_core::{
    meetings, recovery,
    session::{Choice, Sessions, reconcile},
    storage::Owner,
};
use serde_json::{Value, json};
use std::{fs, path::Path};
use uuid::Uuid;

/// Commit one ordinary synthetic edit through the normal owner.
fn edit(owner: &mut Owner, revision: i64, mut command: Value) -> Value {
    command["version"] = json!(1);
    command["expectedRevision"] = json!(revision);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    meetings::execute(owner.connection(true).unwrap(), command).unwrap()
}

/// Two peers disagree about the same deadline. No provider or live account is involved.
fn conflict(root: &Path) -> Owner {
    let source = root.join("original.daymark");
    let other = root.join("peer.daymark");
    let mut local = Owner::create(&source).unwrap();
    let topic = edit(&mut local, 0, json!({"kind":"topic","title":"Synthetic"}));
    let state = edit(
        &mut local,
        1,
        json!({"kind":"task","topicId":topic["topicIds"][0],
        "action":{"title":"Draft","planned":[],"due":"2031-02-01"}}),
    );
    drop(local);
    fs::copy(&source, &other).unwrap();
    let mut local = Owner::open(&source).unwrap();
    let mut peer = Owner::open(&other).unwrap();
    for (owner, day) in [(&mut local, "2031-02-02"), (&mut peer, "2031-02-03")] {
        edit(
            owner,
            2,
            json!({"kind":"week","edit":{"field":"deadline","value":day,
            "taskId":state["tasks"][0]["id"],"occurrenceId":state["occurrences"][0]["id"]}}),
        );
    }
    let packet = reconcile::outbound(&mut peer).unwrap();
    assert_eq!(
        reconcile::inbound(&mut local, &packet).unwrap()["conflicts"],
        1
    );
    local
}

/// Recover at a new path and confirm only reconciliation receipts survive the identity change.
fn recover(owner: &mut Owner, root: &Path, name: &str, receipts: u64) -> Owner {
    let snapshot = root.join(format!("{name}.daymark-backup"));
    let destination = root.join(format!("{name}.daymark"));
    let plan = recovery::snapshot(owner.connection(false).unwrap(), &snapshot).unwrap();
    let copied =
        recovery::independent_copy(&snapshot, plan["token"].as_str().unwrap(), &destination)
            .unwrap();
    assert_ne!(copied["repositoryId"], plan["repositoryId"]);
    assert_ne!(copied["historyId"], plan["historyId"]);
    assert_eq!(copied["counts"]["mutation_receipt"], receipts);
    Owner::open(&destination).unwrap()
}

/// A detached copy must support the same review. A subsequent copy must retain its resolution.
#[test]
fn restored_conflict_can_be_resolved_without_changing_the_original() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path();
    let mut source = conflict(root);
    let status = reconcile::status(&mut source, root).unwrap();
    let mut copy = recover(&mut source, root, "pending", 1);
    let review = reconcile::status(&mut copy, root).unwrap();
    assert_eq!(review["conflicts"], status["conflicts"]);
    assert_eq!(review["provider"], Value::Null);
    let path = copy.path().to_owned();
    drop(copy);
    let mut host = Sessions::default();
    host.set_backup_folder(root.to_owned());
    host.dispatch("A", json!({"kind":"open"}), Choice::File(&path))
        .unwrap();
    let action = json!({"kind":"reconcile","command":{"kind":"resolve","expectedRevision":review["revision"],
        "id":review["conflicts"][0]["id"],"choice":"remote"}});
    let resolved = host.dispatch("A", action, Choice::None).unwrap();
    assert_eq!(resolved["conflicts"], json!([]));
    host.close("A");
    let mut copy = Owner::open(&path).unwrap();
    let mut next = recover(&mut copy, root, "resolved", 2);
    assert_eq!(
        reconcile::status(&mut next, root).unwrap()["conflicts"],
        json!([])
    );
    let view = meetings::execute(
        next.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap();
    assert_eq!(view["occurrences"][0]["due"], "2031-02-03");
    assert_eq!(reconcile::status(&mut source, root).unwrap(), status);
}
