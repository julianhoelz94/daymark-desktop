//! Exercise synthetic paste, independent associations, safety checks and portable copies.
use base64::{Engine, engine::general_purpose::STANDARD};
use daymark_core::{meetings::execute, recovery, storage::Owner};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Supply a fresh envelope for the committed revision.
fn mutation(revision: u64, mut command: Value) -> Value {
    command["version"] = json!(1);
    command["expectedRevision"] = json!(revision);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    command
}

/// Route a normal edit through the host-independent service.
fn apply(db: &mut Connection, revision: u64, edit: Value) -> Value {
    execute(
        db,
        mutation(
            revision,
            json!({"kind":"workflow","feature":"resources","edit":edit}),
        ),
    )
    .unwrap()
}

/// Start with one generated topic and no stored samples.
fn setup() -> (TempDir, Owner, Value) {
    let dir = tempdir().unwrap();
    let mut owner = Owner::create(&dir.path().join("Cove.daymark")).unwrap();
    let topic = execute(
        owner.connection(true).unwrap(),
        mutation(
            0,
            json!({"kind":"topic","title":Uuid::new_v4().to_string()}),
        ),
    )
    .unwrap();
    (dir, owner, topic["topicIds"][0].clone())
}

/// Preserve filename, bytes and a neutral media type across platform-independent file references.
fn file(bytes: &[u8]) -> Value {
    json!({"kind":"file","title":"Draft","filename":"原稿 Ⅲ.bin","mime":"application/octet-stream","payload":STANDARD.encode(bytes)})
}

/// A resource add can include several files in one transaction.
fn add(topic: &Value, items: Value) -> Value {
    json!({"kind":"add","topicId":topic,"items":items})
}

/// Check SQLite's independent physical and logical counts.
fn inventory(db: &Connection) -> (i64, i64, i64, i64) {
    db.query_row(
        "SELECT (SELECT count(*) FROM resource_blob),(SELECT count(*) FROM resource),
        (SELECT count(*) FROM resource_format),(SELECT count(*) FROM pragma_foreign_key_check)",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .unwrap()
}

#[test]
fn duplicates_replay_without_receipt_payloads_and_restore_exactly() {
    let (dir, mut owner, topic) = setup();
    let db = owner.connection(true).unwrap();
    let bytes = Uuid::new_v4().into_bytes();
    let mut second = file(&bytes);
    second["filename"] = json!("別.bin");
    let edit = add(&topic, json!([file(&bytes), second]));
    let command = mutation(
        1,
        json!({"kind":"workflow","feature":"resources","edit":edit}),
    );
    let saved = execute(db, command.clone()).unwrap();
    assert_eq!(execute(db, command.clone()).unwrap(), saved);
    let mut conflict = command;
    conflict["edit"]["items"][0]["payload"] = json!(STANDARD.encode([1, 2, 3]));
    assert_eq!(execute(db, conflict), Err("mutation_conflict"));
    let items = &saved["workflows"]["resources"]["items"];
    assert_eq!(items.as_array().unwrap().len(), 2);
    assert_ne!(items[0]["id"], items[1]["id"]);
    assert_eq!(items[0]["hash"], items[1]["hash"]);
    assert_eq!(items[0]["filename"], "原稿 Ⅲ.bin");
    let receipt: String = db
        .query_row(
            "SELECT request || result FROM mutation_receipt WHERE result_revision=2",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!receipt.contains(&STANDARD.encode(bytes)));
    assert_eq!(inventory(db), (1, 2, 2, 0));
    let backup = dir.path().join("checked.daymark-backup");
    let report = recovery::snapshot(db, &backup).unwrap();
    let copy = dir.path().join("new.daymark");
    recovery::independent_copy(&backup, report["token"].as_str().unwrap(), &copy).unwrap();
    let mut restored = Owner::open(&copy).unwrap();
    let db = restored.connection(false).unwrap();
    assert_eq!(inventory(db), (1, 2, 2, 0));
    let result = execute(db, json!({"version":1,"kind":"read"})).unwrap();
    assert_eq!(result["workflows"]["resources"]["items"], *items);
    let raw: Vec<u8> = db
        .query_row("SELECT bytes FROM resource_blob", [], |row| row.get(0))
        .unwrap();
    assert_eq!(raw, bytes);
}

#[test]
fn a_new_and_existing_resource_can_share_and_unlink_individual_targets() {
    let (_dir, mut owner, topic) = setup();
    let db = owner.connection(true).unwrap();
    let state=execute(db,mutation(1,json!({"kind":"capture","topicId":topic,"meeting":"Editorial","action":{"title":"Cover"}}))).unwrap();
    let task = json!({"kind":"task","id":state["tasks"][0]["id"]});
    let meeting = json!({"kind":"meeting","id":state["meetings"][0]["id"]});
    let note = json!({"kind":"note","id":state["meetings"][0]["id"]});
    let mut edit = add(&topic, json!([file(&[1, 2, 3])]));
    edit["target"] = task.clone();
    let added = apply(db, 2, edit);
    let id = &added["workflows"]["resources"]["items"][0]["id"];
    let link = json!({"kind":"link","resourceId":id,"target":meeting});
    apply(db, 3, link.clone());
    assert_eq!(apply(db, 4, link)["revision"], 4);
    let result = apply(db, 4, json!({"kind":"link","resourceId":id,"target":note}));
    assert_eq!(
        result["workflows"]["resources"]["links"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let unlink = json!({"kind":"unlink","resourceId":id,"target":task});
    let result = apply(db, 5, unlink.clone());
    let links = result["workflows"]["resources"]["links"]
        .as_array()
        .unwrap();
    assert_eq!(links.len(), 2);
    assert!(links.iter().all(|l| l["kind"] != "task"));
    assert_eq!(apply(db, 6, unlink)["revision"], 6);
    let rename = json!({"kind":"rename","resourceId":id,"title":" New title "});
    let state = apply(db, 6, rename.clone());
    assert_eq!(
        state["workflows"]["resources"]["items"][0]["title"],
        "New title"
    );
    assert_eq!(apply(db, 7, rename)["revision"], 7);
    for (revision, target) in [(7, meeting), (8, note)] {
        apply(
            db,
            revision,
            json!({"kind":"unlink","resourceId":id,"target":target}),
        );
    }
    assert_eq!(inventory(db), (1, 1, 1, 0));
}

/// Supply one candidate without the picker to exercise service-level checks.
fn content(kind: &str, mime: &str, bytes: &[u8]) -> Value {
    json!({"title":"Content","mime":mime,"kind":kind,"payload":STANDARD.encode(bytes)})
}

/// Expect a failed resource edit without incrementing the revision.
fn rejected(db: &mut Connection, edit: &Value, error: &str) {
    let request = mutation(
        1,
        json!({"kind":"workflow","feature":"resources","edit":edit}),
    );
    assert_eq!(execute(db, request), Err(error));
    assert_eq!(inventory(db), (0, 0, 0, 0));
}

#[test]
fn invalid_batches_and_mid_write_errors_leave_no_rows_or_references() {
    let (_dir, mut owner, topic) = setup();
    let db = owner.connection(true).unwrap();
    let first = file(&[1, 2, 3]);
    for (field, raw) in [
        ("payload", "==="),
        ("payload", ""),
        ("filename", "../path"),
        ("filename", "C:\\folder"),
        ("filename", ".."),
        ("path", "/home/name"),
        ("title", "  "),
        ("title", "a\0b"),
        ("mime", "missing"),
        ("mime", "a/b;c=d"),
        ("kind", "bookmark"),
    ] {
        let mut second = first.clone();
        second[field] = json!(raw);
        rejected(db, &add(&topic, json!([first, second])), "invalid_request");
    }
    for invalid in [
        json!({"kind":"other"}),
        add(&topic, json!([])),
        add(&topic, json!([content("code", "text/plain", &[0, 1])])),
        add(&topic, json!([content("code", "text/plain", &[255])])),
        add(&topic, json!([content("other", "text/plain", b"data")])),
        add(
            &topic,
            json!([content("snippet", "text/plain", &vec![b'a'; (1 << 20) + 1])]),
        ),
        add(&topic, json!(vec![first.clone(); 17])),
    ] {
        rejected(db, &invalid, "invalid_request");
    }
    let mut edit = add(&topic, json!([first]));
    edit["target"] = json!({"kind":"meeting","id":Uuid::new_v4().to_string()});
    rejected(db, &edit, "out_of_scope");
    edit["target"]["kind"] = json!("foreign");
    rejected(db, &edit, "invalid_request");
    db.execute_batch(
        "CREATE TEMP TRIGGER fail_second BEFORE INSERT ON resource_format
 WHEN (SELECT count(*) FROM resource_format)=1 BEGIN SELECT RAISE(ABORT,'synthetic'); END;",
    )
    .unwrap();
    rejected(
        db,
        &add(&topic, json!([first, file(&[4, 5, 6])])),
        "storage_error",
    );
    db.execute_batch("DROP TRIGGER fail_second").unwrap();
    assert_eq!(apply(db, 1, add(&topic, json!([first])))["revision"], 2);
}

#[test]
fn links_are_checked_and_original_text_bytes_survive() {
    let (_dir, mut owner, topic) = setup();
    let db = owner.connection(true).unwrap();
    for url in [
        "file:///tmp/one",
        "https://u:p@test.invalid",
        "https://test.invalid?api-key=1",
    ] {
        let item = content("bookmark", "text/uri-list", url.as_bytes());
        rejected(db, &add(&topic, json!([item])), "invalid_request");
    }
    let inputs = [
        (
            "bookmark",
            "text/uri-list",
            "HTTPS://Sample.test/été?v=a%20b#s",
        ),
        ("code", "text/plain", " \tconst example = 'π';\r\n"),
        ("snippet", "text/plain", "\u{feff}原稿\n "),
        ("table", "text/tab-separated-values", "A\t\tB\nC\tD\t"),
    ];
    let batch = inputs.map(|(kind, mime, text)| content(kind, mime, text.as_bytes()));
    let result = apply(db, 1, add(&topic, json!(batch)));
    for (index, (kind, _, value)) in inputs.iter().enumerate() {
        let item = &result["workflows"]["resources"]["items"][index];
        assert_eq!(item["kind"], *kind);
        let bytes: Vec<u8> = db
            .query_row(
                "SELECT bytes FROM resource_blob WHERE hash=?",
                [item["hash"].as_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bytes, value.as_bytes());
    }
}

#[test]
fn images_accept_bounded_original_containers_only() {
    let (_dir, mut owner, topic) = setup();
    let db = owner.connection(true).unwrap();
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.extend_from_slice(&[0; 64]);
    for mime in ["image/png", "image/tiff", "image/webp"] {
        let mut invalid = content("image", mime, b"broken");
        invalid["filename"] = json!("invalid");
        rejected(db, &add(&topic, json!([invalid])), "invalid_request");
    }
    let batch = [
        ("image/png", png.as_slice()),
        ("image/jpeg", b"\xff\xd8\xffx"),
        ("image/gif", b"GIF89a"),
        ("image/webp", b"RIFF1234WEBP"),
    ]
    .map(|(mime, bytes)| {
        let mut item = content("image", mime, bytes);
        item["filename"] = json!("图");
        item
    });
    apply(db, 1, add(&topic, json!(batch)));
    assert_eq!(inventory(db), (4, 4, 4, 0));
}

#[test]
fn owning_session_requires_authorization_and_never_clobbers_exports() {
    use daymark_core::session::{Choice, Sessions};
    let (dir, mut owner, topic) = setup();
    let db = owner.connection(true).unwrap();
    let url = "https://docs.example/review?view=8";
    let bytes = Uuid::new_v4().into_bytes();
    let result = apply(
        db,
        1,
        add(
            &topic,
            json!([
                file(&bytes),
                content("bookmark", "text/uri-list", url.as_bytes())
            ]),
        ),
    );
    let items = &result["workflows"]["resources"]["items"];
    let resource = json!({"resourceId":items[0]["id"],"hash":items[0]["hash"]});
    let bookmark = json!({"resourceId":items[1]["id"],"hash":items[1]["hash"]});
    drop(owner);
    let mut host = Sessions::default();
    let path = dir.path().join("Cove.daymark");
    host.dispatch("main", json!({"kind":"open"}), Choice::File(&path))
        .unwrap();
    let read = json!({"kind":"resource","command":resource});
    assert_eq!(
        host.dispatch("other", read.clone(), Choice::None),
        Err("no_repository")
    );
    assert_eq!(
        host.dispatch("main", read, Choice::None).unwrap()["payload"],
        STANDARD.encode(bytes)
    );
    let open = json!({"kind":"openBookmark","command":bookmark});
    assert_eq!(
        host.dispatch("main", open.clone(), Choice::None),
        Ok(Value::Null)
    );
    assert_eq!(
        host.dispatch("main", open, Choice::Confirmed),
        Ok(json!({"url":url}))
    );
    let save = json!({"kind":"saveResource","command":resource});
    let destination = dir.path().join("原稿.bin");
    assert_eq!(
        host.dispatch("main", save.clone(), Choice::None),
        Ok(json!(false))
    );
    assert!(!destination.exists());
    assert_eq!(
        host.dispatch("main", save.clone(), Choice::File(&destination)),
        Ok(json!(true))
    );
    assert_eq!(std::fs::read(&destination).unwrap(), bytes);
    std::fs::write(&destination, "preserve").unwrap();
    assert_eq!(
        host.dispatch("main", save, Choice::File(&destination)),
        Err("unsafe_path")
    );
    assert_eq!(std::fs::read(&destination).unwrap(), b"preserve");
}
