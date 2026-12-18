//! Exercise durable goal membership and independent workload estimates in disposable repositories.
use daymark_core::{Result, meetings::execute, storage::Owner};
use serde_json::{Value, json};
use tempfile::tempdir;
use uuid::Uuid;

/// Submit one versioned intent through the normal receipt and revision checks.
fn submit(file: &mut Owner, rev: i64, mut command: Value) -> Result<Value> {
    command["version"] = json!(1);
    command["expectedRevision"] = json!(rev);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    execute(file.connection(true)?, command)
}

/// Send a view edit to the same route as the desktop.
fn edit(file: &mut Owner, rev: i64, change: Value) -> Result<Value> {
    submit(
        file,
        rev,
        json!({"kind":"workflow","feature":"views","edit":change}),
    )
}

/// Seed one task and return its stable identity.
fn seed(file: &mut Owner) -> Value {
    let topic = submit(file, 0, json!({"kind":"topic","title":"Studio"})).unwrap();
    let task = submit(
        file,
        1,
        json!({"kind":"task","topicId":topic["topicIds"][0],"action":{"title":"First proofs"}}),
    )
    .unwrap();
    task["tasks"][0]["id"].clone()
}

/// Goal links are unique and durable. Removing a link or goal never removes work.
#[test]
fn goal_links_and_estimates_survive_refresh_without_cloning_tasks() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("goals.daymark");
    let mut file = Owner::create(&path).unwrap();
    let task = seed(&mut file);
    let original = edit(&mut file, 2, json!({"kind":"create","title":"  Cover  "})).unwrap();
    let goal = &original["workflows"]["views"]["goals"][0];
    assert_eq!(goal["title"], "Cover");
    let id = &goal["id"];
    let mut link = json!({"kind":"link","goalId":id,"taskId":task,"linked":true});
    let updated = edit(&mut file, 3, link.clone()).unwrap();
    assert_eq!(edit(&mut file, 4, link.clone()).unwrap(), updated);
    let mut estimate = json!({"kind":"estimate","taskId":task,"minutes":0});
    let zero = edit(&mut file, 4, estimate.clone()).unwrap();
    assert_eq!(
        zero["workflows"]["views"]["estimates"][task.as_str().unwrap()],
        0
    );
    assert_eq!(edit(&mut file, 5, estimate.clone()).unwrap(), zero);
    estimate["minutes"] = json!(1440);
    let saved = edit(&mut file, 5, estimate.clone()).unwrap();
    assert_eq!(saved["tasks"], original["tasks"]);
    assert_eq!(saved["occurrences"], original["occurrences"]);
    drop(file);
    let mut file = Owner::open(&path).unwrap();
    let restored = execute(
        file.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap();
    assert_eq!(restored["workflows"]["views"], saved["workflows"]["views"]);
    let views = &restored["workflows"]["views"];
    assert_eq!(views["goals"][0]["tasks"], json!([task]));
    assert_eq!(views["estimates"][task.as_str().unwrap()], 1440);
    link["linked"] = json!(false);
    assert_eq!(edit(&mut file, 5, link.clone()), Err("stale_revision"));
    let separate = edit(&mut file, 6, link.clone()).unwrap();
    assert_eq!(
        separate["workflows"]["views"]["goals"][0]["tasks"],
        json!([])
    );
    assert_eq!(edit(&mut file, 7, link.clone()).unwrap(), separate);
    estimate["minutes"] = Value::Null;
    let cleared = edit(&mut file, 7, estimate).unwrap();
    assert_eq!(cleared["workflows"]["views"]["estimates"], json!({}));
    link["linked"] = json!(true);
    edit(&mut file, 8, link).unwrap();
    let removed = edit(&mut file, 9, json!({"kind":"remove","goalId":id})).unwrap();
    assert_eq!(removed["workflows"]["views"]["goals"], json!([]));
    assert_eq!(removed["tasks"], original["tasks"]);
}

/// Reject malformed edits or cross-repository keys before storing any relationship.
#[test]
fn validation_rejects_foreign_or_invalid_contributions() {
    let dir = tempdir().unwrap();
    let mut file = Owner::create(&dir.path().join("invalid.daymark")).unwrap();
    let task = seed(&mut file);
    for invalid in [
        json!({"kind":"estimate","taskId":task,"minutes":-1}),
        json!({"kind":"estimate","taskId":task,"minutes":1441}),
        json!({"kind":"estimate","taskId":task,"minutes":1.5}),
        json!({"kind":"estimate","taskId":"no","minutes":3}),
        json!({"kind":"create","title":" "}),
        json!({"kind":"create","title":"x".repeat(161)}),
        json!({"kind":"create","title":"sample","extra":0}),
        json!({"kind":"link","goalId":task,"taskId":task,"linked":1}),
    ] {
        assert_eq!(edit(&mut file, 2, invalid), Err("invalid_request"));
    }
    let foreign = Uuid::new_v4().to_string();
    for missing in [
        json!({"kind":"estimate","taskId":foreign,"minutes":3}),
        json!({"kind":"link","goalId":foreign,"taskId":task,"linked":true}),
        json!({"kind":"remove","goalId":foreign}),
    ] {
        assert_eq!(edit(&mut file, 2, missing), Err("out_of_scope"));
    }
}
