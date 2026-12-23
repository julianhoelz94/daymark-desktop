//! Topic ownership, archival and rendering records in a disposable local repository.
use daymark_core::{Result, meetings::execute, storage::Owner};
use serde_json::{Value, json};
use tempfile::tempdir;
use uuid::Uuid;

/// Submit one versioned intent on the same connection the UI would use.
fn write(file: &mut Owner, rev: i64, mut edit: Value) -> Result<Value> {
    edit["expectedRevision"] = json!(rev);
    edit["version"] = json!(1);
    edit["mutationId"] = json!(Uuid::new_v4().to_string());
    execute(file.connection(true)?, edit)
}

/// Construct one typed edit. Name and position must never select the affected topic.
fn change(id: &Value, field: &str, value: Value) -> Value {
    json!({"kind":"manageTopic","edit":{"topicId":id,"field":field,"value":value}})
}

/// The palette wraps after seven creations and never repaints an existing topic.
#[test]
fn new_topics_cycle_through_the_palette_and_keep_custom_colors() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("colors.daymark");
    let mut file = Owner::create(&path).unwrap();
    let expected = [
        "#007AFF", "#FF3B30", "#34C759", "#FFCC00", "#32ADE6", "#FF2D55", "#00A99D",
    ];
    let mut state = Value::Null;
    for (index, color) in expected.into_iter().enumerate() {
        state = write(
            &mut file,
            index as i64,
            json!({"kind":"topic","title":format!("Topic {index}")}),
        )
        .unwrap();
        assert_eq!(state["topics"][index]["color"], color);
    }
    let first = &state["topicIds"][0];
    write(&mut file, 7, change(first, "color", json!("#aB12cd"))).unwrap();
    write(&mut file, 8, change(first, "archived", json!(true))).unwrap();
    drop(file);
    let mut file = Owner::open(&path).unwrap();
    let next = write(&mut file, 9, json!({"kind":"topic","title":"Next"})).unwrap();
    assert_eq!(next["topics"][7]["color"], expected[0]);
    assert_eq!(next["topics"][0]["color"], "#aB12cd");
    assert_eq!(next["topics"][1], state["topics"][1]);
}

/// Duplicate rejection spans multiple Unicode cases, whitespace and archived names.
#[test]
fn topic_names_are_trimmed_and_unique_across_archives() {
    let dir = tempdir().unwrap();
    let mut file = Owner::create(&dir.path().join("fresh.daymark")).unwrap();
    let created = write(
        &mut file,
        0,
        json!({"kind":"topic","title":"  Über  den  Wolken  "}),
    )
    .unwrap();
    assert_eq!(created["topics"][0]["title"], "Über  den  Wolken");
    let id = &created["topicIds"][0];
    write(&mut file, 1, change(id, "archived", json!(true))).unwrap();
    let new = write(&mut file, 2, json!({"kind":"topic","title":"Trial"})).unwrap();
    let other = &new["topicIds"][1];
    let duplicate = json!("  ÜBER den\tWolken ");
    for intent in [
        json!({"kind":"topic","title":duplicate}),
        change(other, "title", duplicate),
    ] {
        assert_eq!(write(&mut file, 3, intent), Err("duplicate_topic"));
    }
    for (field, v) in [
        ("archived", json!(0)),
        ("title", json!("  ")),
        ("color", json!("url(example)")),
        ("color", json!("#zzzzzz")),
        ("position", json!(-1)),
        ("position", json!(2)),
        ("unknown", json!(true)),
    ] {
        assert_eq!(
            write(&mut file, 3, change(id, field, v)),
            Err("invalid_request")
        );
    }
    assert_eq!(
        write(
            &mut file,
            3,
            change(&json!(Uuid::new_v4().to_string()), "archived", json!(true))
        ),
        Err("out_of_scope")
    );
    let noop = write(&mut file, 3, change(id, "position", json!(0))).unwrap();
    assert_eq!(noop, new);
}

/// Changing ownership metadata never changes the original links or merges like-named tasks.
#[test]
fn reordered_archive_reopens_with_exact_links() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("combined.daymark");
    let mut file = Owner::create(&path).unwrap();
    let title = Uuid::new_v4().to_string();
    write(&mut file, 0, json!({"kind":"topic","title":"Maple"})).unwrap();
    let state = write(&mut file, 1, json!({"kind":"topic","title":"Willow"})).unwrap();
    let a = &state["topicIds"][0];
    let b = &state["topicIds"][1];
    let task = write(
        &mut file,
        2,
        json!({"kind":"task","topicId":a,"action":{"title":title}}),
    )
    .unwrap();
    let capture = json!({"kind":"capture","topicId":b,"meeting":"Review","action":{"title":title},"point":{"text":"Question","reply":"Answer","agendaTaskId":task["tasks"][0]["id"]}});
    let both = write(&mut file, 3, capture.clone()).unwrap();
    assert_eq!(both["tasks"][1]["topicId"], *b);
    assert_eq!(both["links"].as_array().unwrap().len(), 2);
    for (index, (field, v)) in [
        ("position", json!(0)),
        ("color", json!("#aa4499")),
        ("title", json!(" Birch ")),
        ("archived", json!(true)),
    ]
    .into_iter()
    .enumerate()
    {
        write(&mut file, 4 + index as i64, change(b, field, v)).unwrap();
    }
    assert_eq!(
        write(&mut file, 7, change(a, "position", json!(1))),
        Err("stale_revision")
    );
    let late = json!({"kind":"addAction","meetingId":both["meetings"][0]["id"],"replyId":both["replies"][0]["id"],"action":{"title":"Late"}});
    for request in [
        capture,
        late,
        json!({"kind":"task","topicId":b,"action":{"title":"New"}}),
    ] {
        assert_eq!(write(&mut file, 8, request), Err("out_of_scope"));
    }
    drop(file);
    let mut file = Owner::open(&path).unwrap();
    let restored = write(&mut file, 8, change(b, "archived", json!(false))).unwrap();
    assert_eq!(
        restored["topics"][0],
        json!({"id":b,"title":"Birch","color":"#aa4499","archived":false})
    );
    for field in ["tasks", "meetings", "points", "replies", "links"] {
        assert_eq!(restored[field], both[field]);
    }
}
