//! Exercise task workflows through checked repository transactions, never live user data.
use daymark_core::{Result, meetings::execute, storage::Owner};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Submit one versioned intent.
fn write(db: &mut Connection, mut command: Value) -> Result<Value> {
    command["version"] = json!(1);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    command["expectedRevision"] = read(db)["revision"].clone();
    execute(db, command)
}

/// Inspect a fresh projection.
fn read(db: &mut Connection) -> Value {
    execute(db, json!({"version":1,"kind":"read"})).unwrap()
}

/// Seed one unscheduled task with an independent deadline.
fn fixture() -> (TempDir, Owner, Value) {
    let dir = tempdir().unwrap();
    let mut repo = Owner::create(&dir.path().join("tasks.daymark")).unwrap();
    let db = repo.connection(true).unwrap();
    let topic = write(db, json!({"kind":"topic","title":"Studio"})).unwrap();
    let task=write(db,json!({"kind":"task","topicId":topic["topics"][0]["id"],"action":{"title":"Cover","due":"2028-08-01"}})).unwrap();
    (dir, repo, task)
}

/// Use only the workflow dispatch path.
fn edit(db: &mut Connection, edit: Value) -> Result<Value> {
    write(
        db,
        json!({"kind":"workflow","feature":"taskflow","edit":edit}),
    )
}

/// Undo the latest group including generated or promoted records.
fn undo(db: &mut Connection, saved: &Value) -> Result<Value> {
    write(
        db,
        json!({"kind":"workflow","feature":"timeline","edit":{"kind":"undo","revision":saved["revision"]}}),
    )
}

/// Relationship independent of a week, topic or displayed label.
fn related(db: &mut Connection, parent: &Value, relation: &str, title: &str) -> Result<Value> {
    edit(
        db,
        json!({"kind":"related","taskId":parent,"relation":relation,"priority":3,
        "action":{"title":title,"planned":["2028-01-30","2028-02-01"],"due":"2028-02-10"}}),
    )
}

/// Standard checked transition with an empty descendant preview.
fn change(id: &Value, status: &str) -> Value {
    json!({"kind":"transition","today":"2028-01-31","occurrenceId":id,"target":status,"reviewed":[]})
}

/// Create a three-level hierarchy with one terminal sibling and one independent follow-up.
fn tree(db: &mut Connection, base: &Value) -> (Value, Value) {
    let parent = &base["tasks"][0]["id"];
    let children = related(db, parent, "child", "Check type").unwrap();
    let child = &children["tasks"][1]["id"];
    related(db, child, "child", "Grid").unwrap();
    let branch = related(db, parent, "child", "Archive").unwrap();
    edit(db, change(&branch["occurrences"][3]["id"], "not_relevant")).unwrap();
    related(db, parent, "follow", "Send proof").unwrap();
    let snapshot = edit(
        db,
        json!({"kind":"visibility","taskId":parent,"hidden":true}),
    )
    .unwrap();
    let mut intent = change(&snapshot["occurrences"][0]["id"], "completed");
    intent["reviewed"] = review(&snapshot, 2);
    (snapshot, intent)
}

/// Stable review order independent of creation order.
fn review(snapshot: &Value, count: usize) -> Value {
    let mut ids = (1..=count)
        .map(|i| snapshot["tasks"][i]["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    ids.sort();
    json!(ids)
}

/// Include hidden children, preserve previously closed states and keep follow-ups independent.
#[test]
fn parent_completion() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let (before, mut command) = tree(db, &base);
    assert_eq!(edit(db, command.clone()), Err("invalid_request"));
    let follow = &before["tasks"][4];
    assert_eq!(follow["priority"], 3);
    assert_eq!(follow["topicId"], before["tasks"][0]["topicId"]);
    assert_eq!(
        before["workflows"]["taskflow"]["edges"][3]["followsId"],
        base["tasks"][0]["id"]
    );
    command["children"] = json!("parent");
    let parent = edit(db, command.clone()).unwrap();
    assert_eq!(parent["tasks"][0]["status"], "completed");
    assert_eq!(parent["occurrences"][1], before["occurrences"][1]);
    let reopened = edit(db, change(&parent["occurrences"][0]["id"], "waiting")).unwrap();
    assert_eq!(reopened["tasks"][0]["status"], "waiting");
    command["children"] = json!("all");
    let all = edit(db, command.clone()).unwrap();
    assert_eq!(all["tasks"][1]["status"], "completed");
    assert_eq!(all["tasks"][2]["status"], "completed");
    assert_eq!(all["tasks"][3]["status"], "not_relevant");
    assert_eq!(all["tasks"][4], *follow);
    assert_eq!(all["occurrences"][4], before["occurrences"][4]);
    assert_eq!(edit(db, command).unwrap(), all);
    assert_eq!(undo(db, &all).unwrap()["tasks"], reopened["tasks"]);
}

/// Both deletion choices are single reversible groups.
#[test]
fn promote_or_recycle() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let (before, mut intent) = tree(db, &base);
    intent["target"] = json!("delete");
    intent["reviewed"] = review(&before, 3);
    intent["children"] = json!("promote");
    let promoted = edit(db, intent.clone()).unwrap();
    let edges = &promoted["workflows"]["taskflow"]["edges"];
    assert_eq!(edges[0]["parentId"], Value::Null);
    assert_eq!(edges[1]["parentId"], before["tasks"][1]["id"]);
    assert_eq!(promoted["occurrences"][0], before["occurrences"][1]);
    let restored = undo(db, &promoted).unwrap();
    assert_eq!(
        restored["workflows"]["taskflow"],
        before["workflows"]["taskflow"]
    );
    intent["children"] = json!("all");
    let deleted = edit(db, intent).unwrap();
    assert_eq!(deleted["tasks"], json!([before["tasks"][4]]));
    assert_eq!(
        undo(db, &deleted).unwrap()["occurrences"],
        before["occurrences"]
    );
}

/// A changed hierarchy, unknown source, forged existing ID or direct legacy write must fail.
#[test]
fn scope_guards() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let (before, mut intent) = tree(db, &base);
    let task = &base["tasks"][0]["id"];
    intent["children"] = json!("all");
    related(db, task, "child", "New").unwrap();
    assert_eq!(edit(db, intent), Err("stale_revision"));
    assert_eq!(
        related(db, &json!(Uuid::new_v4().to_string()), "child", "x"),
        Err("out_of_scope")
    );
    assert_eq!(related(db, task, "other", "x"), Err("invalid_request"));
    assert_eq!(
        edit(db, json!({"kind":"related","taskId":task,"parentId":task})),
        Err("invalid_request")
    );
    assert_eq!(
        write(
            db,
            json!({"kind":"week","edit":{"taskId":task,"occurrenceId":before["occurrences"][0]["id"],"field":"delete","value":true}})
        ),
        Err("invalid_request")
    );
    let child = &before["tasks"][1]["id"];
    db.execute(
        "UPDATE task_edge SET parent_id=? WHERE task_id=?",
        [child.as_str().unwrap(), task.as_str().unwrap()],
    )
    .unwrap();
    assert_eq!(
        edit(db, change(&base["occurrences"][0]["id"], "completed")),
        Err("out_of_scope")
    );
}

/// A schedule can begin only on an open singleton.
fn start(id: &Value, frequency: &str, missed: &str, today: &str) -> Value {
    json!({"kind":"start","occurrenceId":id,"today":today,
        "rule":{"frequency":frequency,"interval":1,"start":"2028-01-31","weekdays":[],"stop":null,"missed":missed}})
}

/// Parent confirmation cannot implicitly end a repeating child.
#[test]
fn repeating_child() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let child = related(db, &base["tasks"][0]["id"], "child", "Proof").unwrap();
    let instance = &child["occurrences"][1];
    let repeated = edit(db, start(&instance["id"], "monthly", "one", "2028-01-31")).unwrap();
    assert_eq!(repeated["occurrences"][1]["planned"], instance["planned"]);
    let mut intent = change(&base["occurrences"][0]["id"], "completed");
    intent["reviewed"] = review(&child, 1);
    intent["children"] = json!("all");
    let closed = edit(db, intent.clone()).unwrap();
    assert_eq!(closed["occurrences"][2]["originalKey"], "2028-02-29");
    intent["target"] = json!("delete");
    assert_eq!(edit(db, intent.clone()), Err("invalid_request"));
    intent["endSeries"] = review(&child, 1);
    let retired = edit(db, intent).unwrap();
    assert_eq!(retired["workflows"]["taskflow"]["series"][0]["ended"], true);
    assert_eq!(retired["occurrences"][0], closed["occurrences"][1]);
}

/// Default backlog retention, policy changes and reconnect never rewrite materialized instances.
#[test]
fn backlog_and_policy() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    let task = &base["tasks"][0]["id"];
    let initial = edit(db, start(id, "daily", "one", "2028-02-02")).unwrap();
    let mut sync = json!({"kind":"sync","taskId":task,"today":"2028-02-05"});
    assert_eq!(edit(db, sync.clone()).unwrap(), initial);
    let next=edit(db,json!({"kind":"transition","occurrenceId":id,"target":"completed","today":"2028-02-05","reviewed":[]})).unwrap();
    assert_eq!(next["occurrences"][1]["originalKey"], "2028-02-06");
    assert_eq!(next["occurrences"][0]["due"], "2028-08-01");
    assert!(next["occurrences"][1]["due"].is_null());
    let mut policy = json!({"kind":"policy","taskId":task,"missed":"all","today":"2028-02-10"});
    assert_eq!(
        edit(db, policy.clone()).unwrap()["occurrences"],
        next["occurrences"]
    );
    sync["today"] = json!("2028-02-12");
    let more = edit(db, sync.clone()).unwrap();
    assert_eq!(more["occurrences"].as_array().unwrap().len(), 4);
    assert_eq!(more["occurrences"][2]["originalKey"], "2028-02-11");
    assert_eq!(edit(db, sync).unwrap(), more);
    policy["missed"] = json!("one");
    assert_eq!(
        edit(db, policy).unwrap()["occurrences"],
        more["occurrences"]
    );
}

/// Distinct keys survive a move onto an occupied date. Replays produce no extra work.
#[test]
fn separate_occurrences() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    let task = &base["tasks"][0]["id"];
    let first = edit(db, start(id, "daily", "all", "2028-02-02")).unwrap();
    assert_eq!(first["occurrences"].as_array().unwrap().len(), 3);
    let moved=write(db,json!({"kind":"move","occurrenceId":id,"taskId":task,"from":"2028-01-31","to":"2028-02-01"})).unwrap();
    assert_eq!(
        moved["occurrences"][0]["planned"],
        moved["occurrences"][1]["planned"]
    );
    let mut intent = json!({"version":1,"mutationId":Uuid::new_v4().to_string(),"expectedRevision":moved["revision"],
        "kind":"workflow","feature":"taskflow","edit":change(id,"completed")});
    let closed = execute(db, intent.clone()).unwrap();
    assert_eq!(closed["occurrences"][0]["originalKey"], "2028-01-31");
    assert_eq!(closed["occurrences"][1], first["occurrences"][1]);
    assert_eq!(execute(db, intent.clone()).unwrap(), closed);
    intent["mutationId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(execute(db, intent), Err("stale_revision"));
}

/// Every retirement and deletion asks scope. Ending keeps completed history and never schedules.
#[test]
fn scope_and_undo() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    let first = edit(db, start(id, "weekly", "one", "2028-01-31")).unwrap();
    let mut intent = change(id, "not_relevant");
    assert_eq!(edit(db, intent.clone()), Err("invalid_request"));
    intent["scope"] = json!("one");
    let next = edit(db, intent.clone()).unwrap();
    assert_eq!(next["occurrences"][1]["originalKey"], "2028-02-07");
    assert_eq!(
        undo(db, &next).unwrap()["occurrences"],
        first["occurrences"]
    );
    let done = edit(db, change(id, "completed")).unwrap();
    intent["occurrenceId"] = done["occurrences"][1]["id"].clone();
    intent["target"] = json!("delete");
    let removed = edit(db, intent.clone()).unwrap();
    assert_eq!(removed["occurrences"][1]["originalKey"], "2028-02-14");
    intent["occurrenceId"] = removed["occurrences"][1]["id"].clone();
    intent["scope"] = json!("series");
    let ended = edit(db, intent).unwrap();
    assert_eq!(ended["occurrences"], json!([done["occurrences"][0]]));
    assert_eq!(ended["workflows"]["taskflow"]["series"][0]["ended"], true);
    let task = &base["tasks"][0]["id"];
    assert_eq!(
        edit(
            db,
            json!({"kind":"sync","taskId":task,"today":"2029-01-01"})
        )
        .unwrap(),
        ended
    );
}

/// Last occurrence and malformed schedules cannot silently start a new cadence.
#[test]
fn bounded_rules() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    let mut intent = start(id, "weekly", "one", "2028-01-31");
    intent["rule"]["interval"] = json!(0);
    assert_eq!(edit(db, intent.clone()), Err("invalid_request"));
    intent["rule"]["interval"] = json!(1);
    intent["rule"]["stop"] = json!("2028-01-30");
    assert_eq!(edit(db, intent.clone()), Err("invalid_date"));
    intent["rule"]["stop"] = json!("2028-01-31");
    edit(db, intent.clone()).unwrap();
    assert_eq!(edit(db, intent), Err("out_of_scope"));
    let result = edit(db, change(id, "completed")).unwrap();
    assert_eq!(result["occurrences"].as_array().unwrap().len(), 1);
}

/// Undo must not consume a later edit to an automatically generated instance.
#[test]
fn successor_conflict() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    let first = edit(db, start(id, "weekly", "one", "2028-01-31")).unwrap();
    let mut ending = change(id, "delete");
    ending["scope"] = json!("series");
    let stale = json!({"version":1,"mutationId":Uuid::new_v4().to_string(),"expectedRevision":first["revision"],
        "kind":"workflow","feature":"taskflow","edit":ending});
    let closed = edit(db, change(id, "completed")).unwrap();
    assert_eq!(execute(db, stale), Err("stale_revision"));
    let successor = &closed["occurrences"][1];
    let updated = write(
        db,
        json!({"kind":"week","edit":{"taskId":successor["taskId"],"occurrenceId":successor["id"],
        "field":"deadline","value":"2028-02-08"}}),
    )
    .unwrap();
    assert_eq!(undo(db, &closed), Err("timeline_conflict"));
    assert_eq!(read(db)["occurrences"], updated["occurrences"]);
    let ended = edit(db, ending).unwrap();
    assert_eq!(ended["occurrences"], json!([closed["occurrences"][0]]));
}

/// Reconnect must remain bounded. Ending as not relevant retires all pending dates.
#[test]
fn bounded_reconnect() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    let first = edit(db, start(id, "daily", "all", "2028-06-15")).unwrap();
    assert_eq!(first["occurrences"].as_array().unwrap().len(), 129);
    let task = &base["tasks"][0]["id"];
    let rest = edit(
        db,
        json!({"kind":"sync","taskId":task,"today":"2028-06-15"}),
    )
    .unwrap();
    assert_eq!(
        rest["occurrences"].as_array().unwrap().last().unwrap()["originalKey"],
        "2028-06-15"
    );
    let mut intent = change(id, "not_relevant");
    intent["scope"] = json!("series");
    let retired = edit(db, intent).unwrap();
    assert!(
        retired["occurrences"]
            .as_array()
            .unwrap()
            .iter()
            .all(|o| o["status"] == "not_relevant")
    );
    assert_eq!(
        edit(
            db,
            json!({"kind":"policy","missed":"all","taskId":task,"today":"2028-06-16"})
        ),
        Err("out_of_scope")
    );
}

/// A skip with a successor retains the entire tree. A stale cascade must not change its edges.
#[test]
fn skip_parent_keeps_links_and_restores_the_original_occurrence() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    tree(db, &base);
    let before = edit(db, start(id, "daily", "one", "2028-01-31")).unwrap();
    let mut skip = change(id, "delete");
    skip["scope"] = json!("one");
    let mut unsafe_choice = skip.clone();
    unsafe_choice["reviewed"] = review(&before, 3);
    for choice in ["all", "promote"] {
        unsafe_choice["children"] = json!(choice);
        assert_eq!(edit(db, unsafe_choice.clone()), Err("invalid_request"));
        assert_eq!(read(db), before);
    }
    let saved = edit(db, skip).unwrap();
    assert_eq!(saved["tasks"], before["tasks"]);
    assert_eq!(
        saved["workflows"]["taskflow"]["edges"],
        before["workflows"]["taskflow"]["edges"]
    );
    let after = saved["occurrences"].as_array().unwrap();
    assert_eq!(&after[..4], &before["occurrences"].as_array().unwrap()[1..]);
    assert_eq!(after[4]["originalKey"], "2028-02-01");
    assert_eq!(after[4]["taskId"], base["tasks"][0]["id"]);
    let restored = undo(db, &saved).unwrap();
    assert_eq!(restored["occurrences"], before["occurrences"]);
    assert_eq!(
        restored["workflows"]["taskflow"],
        before["workflows"]["taskflow"]
    );
}

/// Ending a series retains its structural identity when completed work survives.
#[test]
fn end_parent_with_history_keeps_children() {
    let (_dir, mut repo, base) = fixture();
    let db = repo.connection(true).unwrap();
    let id = &base["occurrences"][0]["id"];
    edit(db, start(id, "daily", "one", "2028-01-31")).unwrap();
    let next = edit(db, change(id, "completed")).unwrap();
    let before = related(db, &base["tasks"][0]["id"], "child", "Proof").unwrap();
    let mut end = change(&next["occurrences"][1]["id"], "delete");
    end["scope"] = json!("series");
    let retained = edit(db, end).unwrap();
    assert_eq!(
        retained["occurrences"],
        json!([before["occurrences"][0], before["occurrences"][2]])
    );
    assert_eq!(
        retained["workflows"]["taskflow"]["edges"],
        before["workflows"]["taskflow"]["edges"]
    );
    assert_eq!(
        retained["workflows"]["taskflow"]["series"][0]["ended"],
        true
    );
    let restored = undo(db, &retained).unwrap();
    assert_eq!(restored["occurrences"], before["occurrences"]);
    assert_eq!(
        restored["workflows"]["taskflow"],
        before["workflows"]["taskflow"]
    );
}

/// Deleting the final slot or ending without retained history needs an explicit parent decision.
#[test]
fn remove_final_parent_reviews_children_and_undo_restores_both_choices() {
    for (scope, choice) in [("one", "promote"), ("series", "promote"), ("series", "all")] {
        let (_dir, mut repo, base) = fixture();
        let db = repo.connection(true).unwrap();
        let id = &base["occurrences"][0]["id"];
        related(db, &base["tasks"][0]["id"], "child", "Proof").unwrap();
        let mut schedule = start(id, "daily", "one", "2028-01-31");
        if scope == "one" {
            schedule["rule"]["stop"] = json!("2028-01-31");
        }
        let before = edit(db, schedule).unwrap();
        let mut remove = change(id, "delete");
        remove["scope"] = json!(scope);
        remove["reviewed"] = review(&before, 1);
        assert_eq!(edit(db, remove.clone()), Err("invalid_request"));
        assert_eq!(read(db), before);
        remove["children"] = json!(choice);
        let saved = edit(db, remove).unwrap();
        if choice == "all" {
            assert_eq!(saved["tasks"], json!([]));
        } else {
            assert_eq!(saved["tasks"], json!([before["tasks"][1]]));
            assert_eq!(
                saved["workflows"]["taskflow"]["edges"][0]["parentId"],
                Value::Null
            );
        }
        let restored = undo(db, &saved).unwrap();
        assert_eq!(restored["occurrences"], before["occurrences"]);
        assert_eq!(
            restored["workflows"]["taskflow"],
            before["workflows"]["taskflow"]
        );
    }
}
