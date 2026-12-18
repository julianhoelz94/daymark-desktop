//! Offline generated repositories. Exercise the exact window-bound migration command.
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Generated module reference.
const TASKS: &str = "Daymark/雪/Tasks.md";
/// Active settings, never copied from a real profile.
const CONFIG: &str = ".obsidian/plugins/daymark/data.json";

/// Generate canonical independent UUIDs.
fn uuid() -> String {
    Uuid::new_v4().to_string()
}

/// Create one synthetic tree entry.
fn put(root: &Path, name: &str, body: &str) {
    let file = root.join(name);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, body).unwrap();
}

/// Send a renderer operation with a separate native path choice.
fn send(h: &mut Sessions, c: Value, path: Option<&Path>) -> Result<Value> {
    h.dispatch(
        "main",
        json!({"kind":"migrate","command":c}),
        path.map(Choice::File).unwrap_or(Choice::None),
    )
}

/// Freshly identified workspaces.
fn open(h: &mut Sessions, p: &Path, kind: &str) -> Value {
    h.close("main");
    h.dispatch("main", json!({"kind":kind}), Choice::File(p))
        .unwrap()
}

/// Real saved edits for pilot divergence.
fn edit(h: &mut Sessions, mut c: Value, revision: i64) -> Value {
    c["mutationId"] = json!(uuid());
    c["version"] = json!(1);
    c["expectedRevision"] = json!(revision);
    h.dispatch("main", json!({"kind":"execute","command":c}), Choice::None)
        .unwrap()
}

/// An ordinary repository next to, never within, the proposed folder.
fn fixture() -> (TempDir, Sessions, PathBuf, PathBuf) {
    let folder = tempdir().unwrap();
    let mut host = Sessions::default();
    let root = folder.path().join("legacy");
    let pilot = folder.path().join("pilot.daymark");
    open(&mut host, &folder.path().join("scratch.daymark"), "create");
    put(&root, TASKS, &format!("- [ ] {} ^a\n", uuid()));
    (folder, host, root, pilot)
}

/// Deterministic generated Markdown and registry with a manifest independent of the importer.
fn generate(root: &Path, meeting: &str) {
    let other = uuid();
    let key = format!("{TASKS}#^a");
    put(root,CONFIG,&json!({
        "taskStore":"markdown",
        "links":[{"kind":"action","task":key,"meeting":meeting,"point":"q","reply":"r"},{"kind":"agenda","meeting":meeting,"point":"q","task":key}],
        "goals":[{"id":"one","title":"Print","tasks":[key]}],
        "preferences":{"retentionDays":24},
        "focus":[{"id":"timing","task":key,"started":4,"stopped":7}],
        "hours":[{"day":"2028-02-29","minutes":270}],
        "carryovers":[{"source":format!("{meeting}#^q"),"target":format!("{other}#^new")}]
    }).to_string());
    put(
        root,
        "Daymark/雪/A.md",
        &format!(
            "---\nid: {meeting}\ndate: 2028-02-29\n---\n# Test\n? How? ^q\n> Yes ^r\nProse\nDecision: Done\n![[Daymark/雪/resources/bytes]]"
        ),
    );
    put(
        root,
        "Daymark/雪/B.md",
        &format!("---\nid: {other}\n---\n# Other\n? Later ^new"),
    );
    put(root, "Daymark/雪/resources/bytes", &uuid());
    put(
        root,
        "Daymark/Module Tasklist.md",
        "- Ask | Art | Guidance ^template",
    );
    put(root, "Daymark/Archive/old.md", "- [ ] stale ^a");
    put(
        root,
        TASKS,
        "# Board: Layout\n- [ ] Cover | planned=2028-02-28 | due=2028-02-29 | file=Daymark/雪/resources/bytes ^a\n- [x] Cover | parent=a ^b",
    );
}

/// Preview, without writing any records to the active repository.
fn inspect(h: &mut Sessions, root: &Path, revision: i64, compare: bool) -> Value {
    send(
        h,
        json!({"kind":"inspect","expectedRevision":revision,"compare":compare}),
        Some(root),
    )
    .unwrap()
}

/// Approve one preview for one unused file.
fn consent(p: &Value) -> Value {
    json!({"kind":if p["compare"]==true{"reconcile"}else{"import"},"token":p["token"],"omissions":true,"consent":true,"decisions":{}})
}

/// Invalid configuration needs an explicit choice, and every revised review revokes the old one.
#[test]
fn ambiguity_archives_and_cancellation() {
    let (_folder, mut h, root, pilot) = fixture();
    put(&root, CONFIG, "{");
    let before = fs::read(root.join(TASKS)).unwrap();
    let preview = inspect(&mut h, &root, 0, false);
    assert_eq!(preview["store"], "");
    assert_eq!(
        send(&mut h, consent(&preview), Some(&pilot)),
        Err("migration_review")
    );
    put(
        &root,
        CONFIG,
        r#"{"taskStore":"sqlite","sqliteEnabled":false}"#,
    );
    let p = inspect(&mut h, &root, 0, false);
    let selected = send(
        &mut h,
        json!({"kind":"review","token":p["token"],"store":"markdown","names":{}}),
        None,
    )
    .unwrap();
    let id = selected["mapping"]["topic/雪"].as_str().unwrap();
    let revised = send(
        &mut h,
        json!({"kind":"review","token":selected["token"],"store":"markdown","names":{id:"映像"}}),
        None,
    )
    .unwrap();
    assert_eq!(revised["names"][id], "映像");
    send(
        &mut h,
        json!({"kind":"cancel","token":revised["token"]}),
        None,
    )
    .unwrap();
    assert_eq!(
        send(&mut h, consent(&revised), Some(&pilot)),
        Err("migration_review")
    );
    assert_eq!(before, fs::read(root.join(TASKS)).unwrap());
    assert!(!pilot.exists());
}

/// Active SQLite is isolated. Refuse an incomplete store rather than reading a stale file.
#[test]
fn sqlite_only_and_corrupt_sources() {
    let (_folder, mut h, root, pilot) = fixture();
    put(&root, CONFIG, r#"{"taskStore":"sqlite"}"#);
    let db = Connection::open(root.join("Daymark/tasks.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE tasks(path,block,title,status,due,planned,parent);
      INSERT INTO tasks VALUES('Daymark/雪/Tasks.md','a','海','waiting',NULL,'2028-02-29',NULL);",
    )
    .unwrap();
    drop(db);
    let p = inspect(&mut h, &root, 0, false);
    assert_eq!(p["counts"]["task"], 1);
    assert_eq!(p["warnings"][0]["reason"], "inactive");
    send(&mut h, consent(&p), Some(&pilot)).unwrap();
    let state = open(&mut h, &pilot, "open");
    assert_eq!(state["tasks"][0]["title"], "海");
    assert_eq!(state["tasks"][0]["status"], "waiting");
    put(&root, "Daymark/tasks.sqlite-wal", "pending");
    let command = json!({"kind":"inspect","expectedRevision":1,"compare":false});
    assert_eq!(send(&mut h, command, Some(&root)), Err("migration_unsafe"));
}

/// A source edit, moving revision or refusal must preserve both files byte for byte.
#[test]
fn stale_and_unapproved() {
    let (_folder, mut h, root, pilot) = fixture();
    generate(&root, &uuid());
    let p = inspect(&mut h, &root, 0, false);
    put(&root, "new", "changed");
    assert_eq!(
        send(&mut h, consent(&p), Some(&pilot)),
        Err("source_changed")
    );
    let p = inspect(&mut h, &root, 0, false);
    edit(&mut h, json!({"kind":"topic","title":"Later"}), 0);
    assert_eq!(
        send(&mut h, consent(&p), Some(&pilot)),
        Err("stale_revision")
    );
    let p = inspect(&mut h, &root, 1, false);
    let mut request = consent(&p);
    request["omissions"] = json!(false);
    assert_eq!(send(&mut h, request, Some(&pilot)), Err("migration_review"));
    let p = inspect(&mut h, &root, 1, false);
    assert_eq!(
        send(&mut h, consent(&p), Some(&root.join("bad.daymark"))),
        Err("migration_unsafe")
    );
    assert_eq!(
        send(&mut h, json!({"kind":"report"}), None),
        Err("migration_baseline")
    );
    assert!(!pilot.exists());
}

/// Contradictory duplicate IDs, broken links, unsupported fields and blocked external resources.
#[test]
fn individual_omissions() {
    let (_folder, mut h, root, _pilot) = fixture();
    let meeting = uuid();
    put(
        &root,
        CONFIG,
        r#"{"taskStore":"markdown","preferences":{"unsupported":true},"unknown":1,"links":[{}],"hours":[{"day":"2027-02-29"}]}"#,
    );
    put(
        &root,
        TASKS,
        "- [ ] One | parent=bad ^a\n- [ ] Duplicate ^a\n- [x] bad\n- [ ] Missing | file=../../outside ^b\n- [x] Invalid | due=wrong ^c\nfree",
    );
    put(
        &root,
        "Daymark/雪/test.md",
        &format!(
            "---\nid: {meeting}\ninvalid: metadata\n---\n# Notes\n> orphan ^r\n? missing\n@unknown\n![[https://example.invalid]]"
        ),
    );
    put(
        &root,
        "Daymark/雪/bad.md",
        "---\nid: missing\n---\n# Missing",
    );
    put(&root, "Daymark/Module Tasklist.md", "invalid");
    put(&root, "unmapped.md", "loose");
    let p = inspect(&mut h, &root, 0, false);
    for code in [
        "missingAsset",
        "unparsed",
        "duplicateId",
        "invalidTemplate",
        "unresolved",
        "missingParent",
    ] {
        assert!(
            p["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w["reason"] == code),
            "{code}"
        );
    }
    assert!(p["counts"]["resource"].is_null());
}

/// Verify each independently expected entity count before approving a pilot.
fn imported(h: &mut Sessions, root: &Path, pilot: &Path, meeting: &str) -> Value {
    generate(root, meeting);
    let p = inspect(h, root, 0, false);
    assert_eq!(
        p["counts"],
        json!({"topic":1,"task":2,"occurrence":2,"task_edge":1,"meeting":2,"point":2,"reply":1,"prose":1,"meeting_task":2,"point_origin":1,"agenda_template":1,"resource":1,"resource_format":1,"meeting_resource":1,"task_resource":1,"daily_hours":1,"focus_session":1,"goal":1,"goal_task":1,"board":1,"recycle_policy":1})
    );
    let report = send(h, consent(&p), Some(pilot)).unwrap();
    let state = open(h, pilot, "open");
    assert_eq!(send(h, json!({"kind":"report"}), None).unwrap(), report);
    assert_eq!(state["meetings"][0]["id"], meeting);
    assert_eq!(state["links"].as_array().unwrap().len(), 2);
    assert_eq!(state["workflows"]["timebook"]["hours"]["2028-02-29"], 270);
    state
}

/// Exercise independent changes, a conflicting rename, a removed child and a new reply.
#[test]
fn rehearsal_and_offline_reopen() {
    let (folder, mut h, root, pilot) = fixture();
    let meeting = uuid();
    let state = imported(&mut h, &root, &pilot, &meeting);
    edit(
        &mut h,
        json!({"kind":"rename","meetingId":meeting,"title":"Pilot"}),
        1,
    );
    edit(
        &mut h,
        json!({"kind":"agenda","edit":{"kind":"reply","pointId":state["points"][0]["id"],"meetingId":meeting,"text":"Another reply"}}),
        2,
    );
    edit(
        &mut h,
        json!({"kind":"task","topicId":state["topicIds"][0],"action":{"title":"Pilot only"}}),
        3,
    );
    let before = fs::read(&pilot).unwrap();
    put(
        &root,
        TASKS,
        "# Board: Layout\n- [x] Cover | planned=2028-02-28 | due=2028-03-02 | file=Daymark/雪/resources/bytes ^a",
    );
    let path = root.join("Daymark/雪/A.md");
    put(
        &root,
        "Daymark/雪/A.md",
        &fs::read_to_string(path)
            .unwrap()
            .replace("# Test", "# Source"),
    );
    put(&root, "Daymark/雪/resources/bytes", "new bytes");
    let target = folder.path().join("final.daymark");
    let p = inspect(&mut h, &root, 4, true);
    assert_eq!(
        send(&mut h, consent(&p), Some(&target)),
        Err("migration_conflict")
    );
    assert_eq!(fs::read(&pilot).unwrap(), before);
    assert!(!target.exists());
    let p = inspect(&mut h, &root, 4, true);
    let mut request = consent(&p);
    for (index, diff) in p["changes"].as_array().unwrap().iter().enumerate() {
        if diff["required"] == true {
            request["decisions"][index.to_string()] = json!(if diff["kind"] == "conflict" {
                "pilot"
            } else {
                "source"
            });
        }
    }
    let report = send(&mut h, request.clone(), Some(&target)).unwrap();
    assert_eq!(
        send(&mut h, request, Some(&target)),
        Err("migration_review")
    );
    assert_eq!(fs::read(&pilot).unwrap(), before);
    assert!(
        folder
            .path()
            .join(report["originals"].as_str().unwrap())
            .join("pilot.daymark-backup")
            .exists()
    );
    let merged = open(&mut h, &target, "open");
    assert_eq!(merged["meetings"][0]["title"], "Pilot");
    assert_eq!(merged["replies"][1]["text"], "Another reply");
    assert_eq!(merged["tasks"][1]["title"], "Pilot only");
    assert_eq!(merged["tasks"][0]["status"], "completed");
    assert_eq!(merged["occurrences"][0]["due"], "2028-03-02");
    assert_eq!(merged["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(merged["links"], state["links"]);
}

/// A source-only addition and a pilot deletion are explicit. An opposite edit needs a choice.
#[test]
fn deleted_child_and_edited_opposite_side() {
    let (folder, mut h, root, pilot) = fixture();
    put(&root, CONFIG, r#"{"taskStore":"markdown"}"#);
    put(&root, TASKS, "- [ ] Parent ^a\n- [ ] Child | parent=a ^b");
    let p = inspect(&mut h, &root, 0, false);
    send(&mut h, consent(&p), Some(&pilot)).unwrap();
    let state = open(&mut h, &pilot, "open");
    let field = |index: usize, name: &str, value: Value| json!({"kind":"week","edit":{"taskId":state["tasks"][index]["id"],"occurrenceId":state["occurrences"][index]["id"],"field":name,"value":value}});
    edit(&mut h, field(1, "delete", json!(true)), 1);
    edit(&mut h, field(0, "priority", json!(2)), 2);
    put(
        &root,
        TASKS,
        "- [ ] Parent ^a\n- [ ] Rewritten | parent=a ^b\n- [ ] Source addition ^c",
    );
    let p = inspect(&mut h, &root, 3, true);
    let mut request = consent(&p);
    let mut kinds = Vec::new();
    for (n, item) in p["changes"].as_array().unwrap().iter().enumerate() {
        kinds.push(item["kind"].as_str().unwrap());
        if item["required"] == true {
            request["decisions"][n.to_string()] = json!("pilot");
        }
    }
    for kind in ["deleteConflict", "pilotDeleted", "sourceAdded", "pilotEdit"] {
        assert!(kinds.contains(&kind));
    }
    let path = folder.path().join("third.daymark");
    let report = send(&mut h, request, Some(&path)).unwrap();
    assert_eq!(report["verifiedCounts"]["task"], 2);
    let result = open(&mut h, &path, "open");
    assert_eq!(result["tasks"][0]["priority"], 2);
    assert_eq!(result["tasks"][1]["title"], "Source addition");
}

/// Every capability is bound to the exact window, choice and revision.
#[test]
fn malformed_reviews_and_closed_windows() {
    let (_folder, mut h, root, pilot) = fixture();
    let inspect_cmd = json!({"kind":"inspect","expectedRevision":0,"compare":false});
    assert_eq!(send(&mut h, inspect_cmd.clone(), None), Ok(Value::Null));
    h.attach("main", "second");
    assert_eq!(
        send(&mut h, inspect_cmd.clone(), Some(&root)),
        Err("migration_review")
    );
    h.close("second");
    let mut stale = inspect_cmd.clone();
    stale["expectedRevision"] = json!(12);
    assert_eq!(send(&mut h, stale, Some(&root)), Err("stale_revision"));
    let mut bad = inspect_cmd;
    bad["path"] = json!("untrusted");
    assert_eq!(send(&mut h, bad, Some(&root)), Err("invalid_request"));
    let p = inspect(&mut h, &root, 0, false);
    assert_eq!(
        send(
            &mut h,
            json!({"kind":"review","token":p["token"],"store":"fake","names":{}}),
            None
        ),
        Err("migration_invalid")
    );
    put(&root, CONFIG, r#"{"taskStore":"markdown"}"#);
    put(&root, "Daymark/tasks.sqlite", "stale bytes");
    let p = inspect(&mut h, &root, 0, false);
    assert_eq!(
        send(
            &mut h,
            json!({"kind":"review","token":p["token"],"store":"sqlite","names":{}}),
            None
        ),
        Err("migration_invalid")
    );
    let p = inspect(&mut h, &root, 0, false);
    assert_eq!(send(&mut h, consent(&p), None), Ok(Value::Null));
    fs::write(&pilot, b"untouched").unwrap();
    assert_eq!(
        send(&mut h, consent(&p), Some(&pilot)),
        Err("already_exists")
    );
    assert_eq!(fs::read(&pilot).unwrap(), b"untouched");
}

/// Invalid folders, cyclic parents and unrelated note positions remain recoverable.
#[test]
fn invalid_registry_and_moved_note() {
    let (_folder, mut h, root, _pilot) = fixture();
    let uid = uuid();
    let task = format!("{TASKS}#^a");
    put(&root,CONFIG,&json!({
        "taskStore":"markdown","preferences":false,
        "links":[{"task":task,"meeting":uid,"kind":"unknown"},{"task":task,"meeting":uid,"kind":"action","reply":"missing"},{"task":task,"meeting":"other","kind":"action"}],
        "goals":[{"id":"goal","title":"Plan","tasks":[task,task,"missing"]},{"id":"goal","title":"Again","tasks":[]},{"id":"bad","title":"","tasks":[]}],
        "focus":[{"id":"session","task":task,"started":20,"stopped":1}],
        "carryovers":[{"source":format!("{uid}#^q"),"target":format!("{uid}#^q")}],
        "unsupported":[1]
    }).to_string());
    put(
        &root,
        TASKS,
        "- [>] Plan | parent=b ^a\n- [?] Wait | parent=a ^b\n- [-] Stop | unsupported=value ^c\n- [!] Unsupported ^d",
    );
    put(
        &root,
        "Daymark/雪/Moved.md",
        &format!("---\nid: {uid}\n---\n# One\n? Question ^q\n? Duplicate ^q\n? Wrong ^bad block"),
    );
    put(
        &root,
        "Daymark/雪/X.md",
        &format!("---\nid: {uid}\n---\n# Duplicate"),
    );
    put(&root, "Daymark/X/A.md", "# Board: Art");
    let p = inspect(&mut h, &root, 0, false);
    assert_eq!(p["counts"]["meeting"], 1);
    assert_eq!(p["mapping"]["meeting/Daymark/雪/Moved.md"], uid);
    assert!(p["counts"]["task_edge"].is_null());
    let keys = p["names"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    let revised=send(&mut h,json!({"kind":"review","token":p["token"],"store":"markdown","names":{keys[0].clone():"same",keys[1].clone():"Same"}}),None).unwrap();
    assert!(
        revised["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["reason"] == "duplicateTopic")
    );
}

/// A source symlink never grants permission to read adjacent files.
#[cfg(unix)]
#[test]
fn refuse_links_inside_sources() {
    let (folder, mut h, root, _pilot) = fixture();
    std::os::unix::fs::symlink(folder.path(), root.join("outside")).unwrap();
    assert_eq!(
        send(
            &mut h,
            json!({"kind":"inspect","expectedRevision":0,"compare":false}),
            Some(&root)
        ),
        Err("migration_unsafe")
    );
}

/// A reviewed exclusion survives explicit store selection during a later comparison.
#[test]
fn selective_mapping_without_config() {
    let (_folder, mut h, root, pilot) = fixture();
    put(&root, "Daymark/Skip/Tasks.md", "- [ ] Later ^c");
    let p = inspect(&mut h, &root, 0, false);
    let p = send(
        &mut h,
        json!({"kind":"review","token":p["token"],"store":"markdown","names":{}}),
        None,
    )
    .unwrap();
    let topic = p["mapping"]["topic/Skip"].as_str().unwrap();
    let p = send(
        &mut h,
        json!({"kind":"review","token":p["token"],"store":"markdown","names":{topic:""}}),
        None,
    )
    .unwrap();
    assert_eq!(p["counts"]["task"], 1);
    assert_eq!(p["warnings"][0]["reason"], "excluded");
    send(&mut h, consent(&p), Some(&pilot)).unwrap();
    let state = open(&mut h, &pilot, "open");
    assert_eq!(state["topics"].as_array().unwrap().len(), 1);
    let p = inspect(&mut h, &root, 1, true);
    let p = send(
        &mut h,
        json!({"kind":"review","token":p["token"],"store":"markdown","names":{}}),
        None,
    )
    .unwrap();
    assert_eq!(p["changes"], json!([]));
}

/// A note cannot smuggle profile files, the inactive store or database sidecars
/// into a pilot. Keep the legitimate asset and list every rejected reference.
#[test]
fn attachments_skip_private_components_and_databases() {
    let (_folder, mut host, root, pilot) = fixture();
    put(&root, CONFIG, r#"{"taskStore":"markdown"}"#);
    let blocked = [
        CONFIG,
        "Daymark/tasks.sqlite",
        "Daymark/雪/.hidden/sample.txt",
        "Daymark/雪/SeTTinGs/file.txt",
        "Daymark/雪/data.JsOn",
        "Daymark/雪/PROFILE.SQLiTE3-WaL",
        "Daymark/雪/CACHE.Db",
        "Daymark/雪/backup.DayMark-BacKup",
        "Daymark/雪/disguised.bin",
    ];
    let mut tasks = String::new();
    for (index, path) in blocked.iter().enumerate() {
        if *path != CONFIG {
            let bytes = if path.ends_with(".bin") {
                "SQLite format 3\0generated"
            } else {
                "synthetic private data"
            };
            put(&root, path, bytes);
        }
        tasks.push_str(&format!("- [ ] File {index} | file={path} ^i{index}\n"));
    }
    put(&root, "Daymark/雪/resources/sketch.bin", "synthetic sketch");
    tasks.push_str("- [ ] Sketch | file=Daymark/雪/resources/sketch.bin ^sketch");
    put(&root, TASKS, &tasks);
    let report = inspect(&mut host, &root, 0, false);
    assert_eq!(report["counts"]["resource"], 1);
    let warnings = report["warnings"].as_array().unwrap();
    for path in blocked {
        assert!(
            warnings
                .iter()
                .any(|w| w["location"] == path && w["reason"] == "missingAsset")
        );
    }
    send(&mut host, consent(&report), Some(&pilot)).unwrap();
    let db = Connection::open(&pilot).unwrap();
    let counts: (i64, String) = db
        .query_row(
            "SELECT count(*),min(CAST(bytes AS TEXT)) FROM resource_blob",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (1, "synthetic sketch".to_owned()));
}

/// A sixteenth component is accepted. A seventeenth invalidates the entire selection.
#[test]
fn reject_trees_beyond_the_depth_limit() {
    let (_folder, mut host, root, pilot) = fixture();
    put(&root, CONFIG, r#"{"taskStore":"markdown"}"#);
    let prefix = "a/".repeat(15);
    put(&root, &format!("{prefix}ok.txt"), "outer");
    let preview = inspect(&mut host, &root, 0, false);
    assert_eq!(preview["counts"]["task"], 1);
    let deep = format!("{prefix}a/deep.txt");
    put(&root, &deep, "inner");
    let command = json!({"kind":"inspect","expectedRevision":0,"compare":false});
    assert_eq!(
        send(&mut host, command, Some(&root)),
        Err("migration_unsafe")
    );
    assert_eq!(
        send(&mut host, consent(&preview), Some(&pilot)),
        Err("migration_review")
    );
    assert_eq!(fs::read_to_string(root.join(deep)).unwrap(), "inner");
    assert!(!pilot.exists());
}

/// Refused catalogues must leave the entire selected file intact and never import stale Markdown.
fn rejected_catalogue(sql: &str) {
    let (_folder, mut host, root, pilot) = fixture();
    put(&root, CONFIG, r#"{"taskStore":"sqlite"}"#);
    let path = root.join("Daymark/tasks.sqlite");
    let db = Connection::open(&path).unwrap();
    db.execute_batch(sql).unwrap();
    drop(db);
    let before = fs::read(&path).unwrap();
    let command = json!({"kind":"inspect","expectedRevision":0,"compare":false});
    assert_eq!(
        send(&mut host, command, Some(&root)),
        Err("migration_invalid")
    );
    assert_eq!(fs::read(&path).unwrap(), before);
    assert!(!pilot.exists());
}

/// A view must be refused even if it supplies every expected field with a valid value.
#[test]
fn refuse_a_view_masquerading_as_the_task_store() {
    rejected_catalogue(
        "CREATE VIEW tasks(path,block,title,status,due,planned,parent) AS
         SELECT 'Daymark/雪/Tasks.md','a','海','todo',NULL,NULL,NULL;",
    );
}

/// A malformed row after a valid record blocks the whole proposal.
#[test]
fn refuse_partial_import_of_a_malformed_task_store() {
    rejected_catalogue(
        "CREATE TABLE tasks(path,block,title,status,due,planned,parent);
         INSERT INTO tasks VALUES
         ('Daymark/雪/Tasks.md','a','海','todo',NULL,NULL,NULL),
         ('Daymark/雪/Tasks.md','b',X'FF','waiting',NULL,NULL,NULL);",
    );
}

/// A pilot rename can collide with a later source-only folder despite both inputs
/// having unique names individually. Keep the two topic identities independent.
#[test]
fn cutover_checks_normalized_titles_before_and_after_choices() {
    let (folder, mut host, root, pilot) = fixture();
    put(&root, CONFIG, r#"{"taskStore":"markdown"}"#);
    let initial = inspect(&mut host, &root, 0, false);
    send(&mut host, consent(&initial), Some(&pilot)).unwrap();
    let saved = open(&mut host, &pilot, "open");
    let original = saved["topicIds"][0].as_str().unwrap();
    edit(
        &mut host,
        json!({"kind":"manageTopic","edit":{"topicId":original,"field":"title","value":"PrÜf   Studio"}}),
        1,
    );
    let unchanged = fs::read(&pilot).unwrap();
    let path = "Daymark/PRÜF Studio/Tasks.md";
    put(&root, path, "- [ ] New job ^job");
    let target = folder.path().join("final.daymark");
    let blocked = inspect(&mut host, &root, 2, true);
    assert_eq!(blocked["warnings"][0]["reason"], "duplicateTopic");
    assert_eq!(
        send(&mut host, consent(&blocked), Some(&target)),
        Err("migration_review")
    );

    // Make the pilot rename a disputed field. Only a choice of Pilot now collides.
    let check = inspect(&mut host, &root, 2, true);
    let revised=send(&mut host,json!({"kind":"review","token":check["token"],"store":"markdown","names":{original:"Editorial"}}),None).unwrap();
    assert_eq!(revised["warnings"], json!([]));
    let index = revised["changes"]
        .as_array()
        .unwrap()
        .iter()
        .position(|change| change["required"] == true && change["field"] == "title")
        .unwrap();
    let mut apply = consent(&revised);
    apply["decisions"][index.to_string()] = json!("pilot");
    assert_eq!(
        send(&mut host, apply, Some(&target)),
        Err("duplicate_topic")
    );
    assert!(!target.exists());
    assert_eq!(fs::read(&pilot).unwrap(), unchanged);
    assert_eq!(
        fs::read_to_string(root.join(path)).unwrap(),
        "- [ ] New job ^job"
    );

    let check = inspect(&mut host, &root, 2, true);
    let added = check["mapping"]["topic/PRÜF Studio"].as_str().unwrap();
    let fixed = send(
        &mut host,
        json!({"kind":"review","token":check["token"],"store":"markdown","names":{added:"Press"}}),
        None,
    )
    .unwrap();
    assert_eq!(fixed["warnings"], json!([]));
    send(&mut host, consent(&fixed), Some(&target)).unwrap();
    let final_file = open(&mut host, &target, "open");
    let topics = final_file["topics"].as_array().unwrap();
    assert_eq!(topics.len(), 2);
    for (id, name) in [(original, "PrÜf   Studio"), (added, "Press")] {
        assert!(
            topics
                .iter()
                .any(|topic| topic["id"] == id && topic["title"] == name)
        );
    }
}

/// A second comparison against an unchanged source would undo an independent pilot rename.
#[test]
fn reconciled_output_keeps_its_report_without_becoming_a_pilot() {
    let (folder, mut host, root, pilot) = fixture();
    let meeting = uuid();
    let note = "Daymark/雪/Review.md";
    let source = format!("---\nid: {meeting}\n---\n# Source title");
    put(&root, CONFIG, r#"{"taskStore":"markdown"}"#);
    put(&root, note, &source);
    let initial = inspect(&mut host, &root, 0, false);
    send(&mut host, consent(&initial), Some(&pilot)).unwrap();
    open(&mut host, &pilot, "open");
    edit(
        &mut host,
        json!({"kind":"rename","meetingId":meeting,"title":"Pilot title"}),
        1,
    );
    let check = inspect(&mut host, &root, 2, true);
    let target = folder.path().join("final.daymark");
    let report = send(&mut host, consent(&check), Some(&target)).unwrap();
    let saved = open(&mut host, &target, "open");
    assert_eq!(saved["meetings"][0]["title"], "Pilot title");
    let before = fs::read(&target).unwrap();
    let repeat = json!({"kind":"inspect","expectedRevision":1,"compare":true});
    assert_eq!(
        send(&mut host, repeat, Some(&root)).err(),
        Some("migration_baseline")
    );
    assert_eq!(
        send(&mut host, json!({"kind":"report"}), None).unwrap(),
        report
    );
    assert_eq!(fs::read(&target).unwrap(), before);
    assert_eq!(fs::read_to_string(root.join(note)).unwrap(), source);
    open(&mut host, &pilot, "open");
    let retry = inspect(&mut host, &root, 2, true);
    assert_eq!(retry["changes"], check["changes"]);
}
