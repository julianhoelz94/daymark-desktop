//! Exercise guarded fixture use, offline inspection and point recovery on synthetic data only.

use daymark_core::{
    Result,
    session::{Choice, Sessions, reconcile},
    storage::Owner,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::Path};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// A disposable native session without access to any real device profile.
struct Studio {
    /// Drop all locks before the synthetic folder.
    host: Sessions,
    /// Synthetic ownership scope.
    dir: TempDir,
}

impl Studio {
    /// Create a new profile for an isolated repository or encrypted test.
    fn new() -> Self {
        let dir = tempdir().unwrap();
        let mut host = Sessions::default();
        host.set_backup_folder(dir.path().join("settings"));
        Self { host, dir }
    }

    /// The immutable original selected through the file chooser.
    fn path(&self) -> std::path::PathBuf {
        self.dir.path().join("Source.daymark")
    }

    /// Dispatch through the real envelope.
    fn command(&mut self, kind: &str, input: Value, choice: Choice<'_>) -> Result<Value> {
        self.host
            .dispatch("A", json!({"kind":kind,"command":input}), choice)
    }

    /// Open an unused plain file and bind the local device.
    fn create(&mut self) {
        let path = self.path();
        self.host
            .dispatch("A", json!({"kind":"create"}), Choice::File(&path))
            .unwrap();
    }

    /// Drop window state and bind the existing file to a fresh session.
    fn reopen(&mut self) -> Value {
        self.host = Sessions::default();
        self.host
            .set_backup_folder(self.dir.path().join("settings"));
        self.host
            .dispatch("A", json!({"kind":"open"}), Choice::File(&self.path()))
            .unwrap()
    }

    /// Read committed data separately from the review.
    fn state(&mut self) -> Value {
        self.host
            .dispatch("A", json!({"kind":"current"}), Choice::None)
            .unwrap()
    }

    /// No implicit paths.
    fn ask(&mut self, data: Value) -> Result<Value> {
        self.command("health", data, Choice::None)
    }

    /// Simulate a user-selected file for one health operation.
    fn selected(&mut self, data: Value, path: &Path) -> Result<Value> {
        self.command("health", data, Choice::File(path))
    }

    /// Add durable user work with an independent mutation identity.
    fn edit(&mut self, mut data: Value) -> Value {
        data["version"] = json!(1);
        data["expectedRevision"] = self.state()["revision"].clone();
        data["mutationId"] = json!(Uuid::new_v4().to_string());
        self.command("execute", data, Choice::None).unwrap()
    }

    /// Preview only.
    fn plan(&mut self) -> Value {
        let v = self.state()["revision"].clone();
        self.ask(json!({"kind":"generate","revision":v,"anchor":"2033-03-15"}))
            .unwrap()
    }

    /// Try exactly one reviewed decision.
    fn apply(&mut self, p: &Value) -> Result<Value> {
        self.ask(json!({"kind":"apply","token":p["token"],"acknowledged":true}))
    }

    /// Populate the exact frozen graph.
    fn generate(&mut self) -> Value {
        let proposal = self.plan();
        let result = self.apply(&proposal).unwrap();
        assert_eq!(proposal["plan"]["batch"], result["batch"]);
        result["batch"].clone()
    }

    /// Copy an approved revision with no live-file overwrite.
    fn recover(&mut self, plan: &Value, path: &Path) -> Result<Value> {
        self.selected(
            json!({"kind":"recover","token":plan["token"],"acknowledged":true}),
            path,
        )
    }
}

/// Acknowledgement is single-use, stale consent fails, a crash after backup leaves a usable source.
#[test]
fn guarded_proposals_and_failure_after_backup() {
    let mut s = Studio::new();
    s.create();
    let proposal = s.plan();
    s.ask(json!({"kind":"cancel"})).unwrap();
    assert_eq!(s.apply(&proposal), Err("preview_required"));
    let proposal = s.plan();
    assert_eq!(
        s.ask(json!({"kind":"apply","token":proposal["token"],"acknowledged":false})),
        Err("preview_required")
    );
    let stale = s.plan();
    let before = s.edit(json!({"kind":"topic","title":"Other"}));
    assert_eq!(s.apply(&stale), Err("target_changed"));
    assert_eq!(
        s.ask(json!({"kind":"check","revision":0})),
        Err("stale_revision")
    );
    let blocked = s.plan();
    let folder = s
        .dir
        .path()
        .join("settings/rollback")
        .join(before["repositoryId"].as_str().unwrap());
    let batch = blocked["plan"]["batch"].as_str().unwrap();
    fs::create_dir_all(folder.join(format!("{batch}.json"))).unwrap();
    assert_eq!(s.apply(&blocked), Err("backup_failed"));
    assert!(folder.join(format!("{batch}.daymark-backup")).is_file());
    assert_eq!(s.reopen()["topics"], before["topics"]);
    let good = s.plan();
    s.apply(&good).unwrap();
    assert_eq!(s.apply(&good), Err("preview_required"));
    assert_eq!(s.reopen()["revision"], 2);
    assert_eq!(s.apply(&good), Err("preview_required"));
    assert_eq!(
        s.ask(json!({"kind":"generate","revision":2,"anchor":"now","path":"invalid"})),
        Err("invalid_request")
    );
}

/// A generated attachment shared by a new task and an edited generated member both survive.
#[test]
fn selective_removal_and_protected_return_after_restart() {
    let mut s = Studio::new();
    s.create();
    let id = s.generate();
    let before = s.state();
    let reference = &before["tasks"][1]["id"];
    let hash = &before["workflows"]["resources"]["items"][0];
    s.edit(json!({"kind":"week","edit":{"taskId":reference,"occurrenceId":before["occurrences"][1]["id"],
        "field":"priority","value":2}}));
    let state=s.edit(json!({"kind":"task","topicId":before["topicIds"][0],"action":{"title":"Separate","planned":[],"due":null}}));
    let other = &state["tasks"][2]["id"];
    s.edit(json!({"kind":"workflow","feature":"resources","edit":{"kind":"link","resourceId":hash["id"],"target":{"kind":"task","id":other}}}));
    let later = s.reopen();
    let batches = s.ask(json!({"kind":"batches","revision":4})).unwrap();
    assert_eq!(batches[0]["batch"], id);
    assert_eq!(batches[0]["local"], true);
    let review = s
        .ask(json!({"kind":"remove","batch":id,"revision":4}))
        .unwrap();
    assert!(review["plan"]["kept"].as_u64().unwrap() > 0);
    assert_eq!(s.state()["tasks"], later["tasks"]);
    s.apply(&review).unwrap();
    let left = s.reopen();
    assert_eq!(left["meetings"], json!([]));
    assert_eq!(left["tasks"][0]["id"], *reference);
    assert_eq!(left["tasks"][0]["priority"], 2);
    assert_eq!(left["tasks"][1]["id"], *other);
    assert_eq!(left["workflows"]["resources"]["items"][0], *hash);
    assert_eq!(left["workflows"]["resources"]["links"][0]["id"], *other);
    // Replayed task rows receive different SQLite rowids. Identity, counts and content must agree.
    let reconstructed = s
        .ask(json!({"kind":"point","revision":5,"target":4}))
        .unwrap();
    assert_eq!(reconstructed["counts"]["task"], 3);
    let plan = s
        .ask(json!({"kind":"rollback","batch":id,"revision":5}))
        .unwrap();
    assert_eq!(plan["revision"], 0);
    assert!(!plan["differences"].as_array().unwrap().is_empty());
    let dest = s.dir.path().join("Safe.daymark");
    s.recover(&plan, &dest).unwrap();
    let mut copy = Owner::open(&dest).unwrap();
    assert_ne!(copy.identity().0, left["repositoryId"].as_str().unwrap());
    let count: i64 = copy
        .connection(false)
        .unwrap()
        .query_row("SELECT count(*) FROM task", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(s.state(), left);
}

/// Replay the complete deletion in reverse while preserving the original and its later work.
#[test]
fn compare_cancel_restore_and_verify_links() {
    let mut s = Studio::new();
    s.create();
    let id = s.generate();
    let saved = s.state();
    let plan = s
        .ask(json!({"kind":"remove","revision":1,"batch":id}))
        .unwrap();
    assert_eq!(plan["plan"]["removed"], 15);
    s.apply(&plan).unwrap();
    let data = s.ask(json!({"kind":"check","revision":2})).unwrap();
    assert_eq!(data["diagnostic"]["verified"], true);
    assert_eq!(data["history"]["earliest"], 0);
    let before = fs::read(s.path()).unwrap();
    let point = json!({"kind":"point","revision":2,"target":1});
    let report = s.ask(point.clone()).unwrap();
    assert_eq!(report["counts"]["meeting_task"], 2);
    let dest = s.dir.path().join("Recovered.daymark");
    s.ask(json!({"kind":"cancel"})).unwrap();
    assert_eq!(s.recover(&report, &dest), Err("preview_required"));
    let plan = s.ask(point).unwrap();
    s.recover(&plan, &dest).unwrap();
    assert!(fs::read(s.path()).unwrap() == before);
    assert!(s.state()["tasks"].as_array().unwrap().is_empty());
    let mut copy = Sessions::default();
    let restored = copy
        .dispatch("B", json!({"kind":"open"}), Choice::File(&dest))
        .unwrap();
    assert_eq!(restored["links"].as_array().unwrap().len(), 2);
    assert_eq!(
        restored["workflows"]["resources"]["items"],
        saved["workflows"]["resources"]["items"]
    );
    assert_ne!(restored["repositoryId"], saved["repositoryId"]);
}

/// A diagnostics preview must be exact and leak no identifiers, titles or local file details.
#[test]
fn local_health_diagnostic_and_injected_damage() {
    let mut s = Studio::new();
    s.create();
    let batch = s.generate();
    let data = s.state();
    s.host.close("A");
    let path = s.path();
    let scan = json!({"kind":"inspectFile"});
    let ok = s.selected(scan.clone(), &path).unwrap();
    let file = s.dir.path().join("review.json");
    let request = json!({"kind":"export","token":ok["token"]});
    s.selected(request.clone(), &file).unwrap();
    let text = fs::read_to_string(&file).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap(),
        ok["diagnostic"]
    );
    for private in [
        batch.as_str().unwrap(),
        data["topics"][0]["title"].as_str().unwrap(),
        "Source.daymark",
        "http://",
    ] {
        assert!(!text.contains(private));
    }
    assert_eq!(s.selected(request, &file), Err("preview_required"));
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys=OFF; UPDATE resource_blob SET bytes=zeroblob(length);
        UPDATE meeting_task SET task_id='missing';
        ALTER TABLE occurrence RENAME TO original_occurrence;
        CREATE TABLE occurrence AS SELECT * FROM original_occurrence;
        UPDATE occurrence SET original_key='one'; INSERT INTO occurrence SELECT * FROM occurrence;
        PRAGMA user_version=999;",
    )
    .unwrap();
    drop(db);
    let broken = fs::read(&path).unwrap();
    let report = s.selected(scan, &path).unwrap();
    for check in [
        "known",
        "unique",
        "links",
        "foreign",
        "resources",
        "verified",
    ] {
        assert_eq!(report["diagnostic"][check], false);
    }
    assert!(fs::read(path).unwrap() == broken);
}

/// A missing segment fences off older points. A bad later row aborts replay before any output.
#[test]
fn gaps_and_replay_interruption_leave_both_files_untouched() {
    let mut s = Studio::new();
    s.create();
    for name in ["First", "Second", "Third"] {
        s.edit(json!({"kind":"topic","title":name}));
    }
    let file = s.dir.path().join("snapshot.daymark-backup");
    s.host
        .dispatch("A", json!({"kind":"backup"}), Choice::File(&file))
        .unwrap();
    s.host.close("A");
    let path = s.path();
    Connection::open(&path)
        .unwrap()
        .execute_batch(
            "DELETE FROM timeline_delta WHERE revision=1;
        UPDATE timeline_delta SET latest=json_set(latest,'$.title','Mismatch') WHERE revision=2;",
        )
        .unwrap();
    s.reopen();
    let bytes = fs::read(&path).unwrap();
    let report = s.ask(json!({"kind":"check","revision":3})).unwrap();
    assert_eq!(report["history"]["gaps"], json!([2, 1]));
    for target in [0, 1] {
        assert_eq!(
            s.ask(json!({"kind":"point","revision":3,"target":target})),
            Err("history_gap")
        );
    }
    let snapshot = s
        .selected(json!({"kind":"snapshot","revision":3}), &file)
        .unwrap();
    let other = s.dir.path().join("output.daymark");
    fs::write(&file, b"incomplete").unwrap();
    assert_eq!(s.recover(&snapshot, &other), Err("invalid_backup"));
    assert!(!other.exists());
    assert!(fs::read(path).unwrap() == bytes);
}

/// A valid recovery identity can replay in memory and publish ciphertext. A different key cannot.
#[test]
fn encrypted_recovery_never_exports_plaintext() {
    let mut s = Studio::new();
    let path = s.path();
    let key = s.dir.path().join("key");
    let recovery = s.dir.path().join("emergency");
    for (kind, file) in [("create", &path), ("key", &key), ("recovery", &recovery)] {
        s.command("protection", json!({"kind":kind}), Choice::File(file))
            .unwrap();
    }
    let first = s.edit(json!({"kind":"topic","title":"Synthetic protected title"}));
    assert_eq!(
        s.ask(json!({"kind":"generate","revision":1,"anchor":"2031-02-13"})),
        Err("protected_operation")
    );
    s.edit(json!({"kind":"topic","title":"Later"}));
    let report = s.ask(json!({"kind":"check","revision":2})).unwrap();
    assert_eq!(report["history"]["encrypted"], true);
    assert_eq!(report["history"]["snapshots"], json!([]));
    assert_eq!(
        s.selected(json!({"kind":"snapshot","revision":2}), &path),
        Err("protected_operation")
    );
    let review = s
        .ask(json!({"kind":"point","revision":2,"target":1}))
        .unwrap();
    assert_eq!(review["encrypted"], true);
    let output = s.dir.path().join("output.daymark");
    s.recover(&review, &output).unwrap();
    let bytes = fs::read(&output).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("Synthetic protected title"));
    assert_eq!(
        s.ask(json!({"kind":"batches","revision":2})),
        Err("protected_operation")
    );
    s.host.close("A");
    let other = s.dir.path().join("other");
    for (kind, file) in [
        ("create", s.dir.path().join("other.daymark")),
        ("key", other.clone()),
        ("recovery", s.dir.path().join("other-recovery")),
    ] {
        s.command("protection", json!({"kind":kind}), Choice::File(&file))
            .unwrap();
    }
    s.host.close("A");
    s.command("protection", json!({"kind":"open"}), Choice::File(&output))
        .unwrap();
    assert!(
        s.command("protection", json!({"kind":"unlock"}), Choice::File(&other))
            .is_err()
    );
    s.command("protection", json!({"kind":"open"}), Choice::File(&output))
        .unwrap();
    let restored = s
        .command(
            "protection",
            json!({"kind":"unlock","recovery":true}),
            Choice::File(&recovery),
        )
        .unwrap();
    assert_eq!(restored["topics"], first["topics"]);
    assert_eq!(fs::read(output).unwrap(), bytes);
}

/// Peer ownership may change without advancing the head. It still invalidates consent.
#[test]
fn paired_delivery_and_independent_peer_work_survive_selective_removal() {
    let mut s = Studio::new();
    s.create();
    s.host.close("A");
    let peer = s.dir.path().join("peer.daymark");
    let root = s.dir.path().join("settings");
    let mut owner = Owner::open(&s.path()).unwrap();
    reconcile::pair(&mut owner, &root, "hosted", "demo").unwrap();
    drop(owner);
    let config = root.join("connections");
    let held = root.join("paused");
    fs::rename(&config, &held).unwrap();
    s.reopen();
    let pending = s.plan();
    assert_eq!(pending["sync"], false);
    fs::rename(&held, &config).unwrap();
    assert_eq!(s.apply(&pending), Err("target_changed"));
    let id = s.generate();
    let before = s.state();
    let planned = s
        .ask(json!({"kind":"remove","revision":1,"batch":id}))
        .unwrap();
    let local = s.path();
    s.host.close("A");
    fs::copy(&local, &peer).unwrap();
    let mut owner = Owner::open(&peer).unwrap();
    let edit = json!({"kind":"rename","version":1,"expectedRevision":1,"mutationId":Uuid::new_v4().to_string(),
        "meetingId":before["meetings"][0]["id"],"title":"Peer changed"});
    daymark_core::meetings::execute(owner.connection(true).unwrap(), edit).unwrap();
    let packet = reconcile::outbound(&mut owner).unwrap();
    s.reopen();
    assert_eq!(s.apply(&planned), Err("preview_required"));
    s.host.receive("A", &packet).unwrap();
    s.edit(json!({"kind":"topic","title":"Personal work"}));
    let state = s.reopen();
    let proposal = s
        .ask(json!({"kind":"remove","batch":id,"revision":state["revision"]}))
        .unwrap();
    assert_eq!(proposal["plan"]["kept"], 15);
    assert_eq!(s.apply(&proposal), Err("target_changed"));
    let after = s.reopen();
    assert_eq!(after["meetings"][0]["title"], "Peer changed");
    assert_eq!(after["topics"][2]["title"], "Personal work");
}

/// Checked selective removal travels through the same public journal as a regular task edit.
#[test]
fn removal_is_idempotent_on_a_second_generated_peer() {
    let mut s = Studio::new();
    s.create();
    let id = s.generate();
    let peer = s.dir.path().join("peer.daymark");
    s.host.close("A");
    fs::copy(s.path(), &peer).unwrap();
    s.reopen();
    let plan = s
        .ask(json!({"kind":"remove","batch":id,"revision":1}))
        .unwrap();
    s.apply(&plan).unwrap();
    s.host.close("A");
    let mut owner = Owner::open(&s.path()).unwrap();
    let packet = reconcile::outbound(&mut owner).unwrap();
    let mut recipient = Owner::open(&peer).unwrap();
    assert_eq!(
        reconcile::inbound(&mut recipient, &packet).unwrap()["received"],
        1
    );
    assert_eq!(
        reconcile::inbound(&mut recipient, &packet).unwrap()["received"],
        0
    );
    let view = daymark_core::meetings::execute(
        recipient.connection(false).unwrap(),
        json!({"kind":"read","version":1}),
    )
    .unwrap();
    for field in ["topics", "tasks", "links", "meetings"] {
        assert_eq!(view[field], json!([]));
    }
}

/// Only verified deliveries are available by opaque selection. An unlisted ID cannot select a path.
#[test]
fn retained_snapshot_is_compared_only_after_an_independent_recheck() {
    let mut s = Studio::new();
    s.create();
    s.edit(json!({"kind":"topic","title":"One"}));
    let state = s
        .command("schedule", json!({"kind":"status"}), Choice::None)
        .unwrap();
    let destination = &state["destinations"][0];
    s.command(
        "schedule",
        json!({"kind":"manual","id":destination["id"]}),
        Choice::None,
    )
    .unwrap();
    s.edit(json!({"kind":"topic","title":"Two"}));
    let summary = s.ask(json!({"kind":"check","revision":2})).unwrap();
    assert_eq!(
        s.ask(json!({"kind":"snapshot","revision":2})),
        Ok(Value::Null)
    );
    let diagnostic = s.dir.path().join("after-cancel.json");
    s.selected(
        json!({"kind":"export","token":summary["token"]}),
        &diagnostic,
    )
    .unwrap();
    let entry = &summary["history"]["snapshots"][0];
    assert_eq!(entry["revision"], 1);
    let request = json!({"kind":"retained","id":entry["id"],"revision":2});
    let review = s.ask(request.clone()).unwrap();
    assert_eq!(review["revision"], 1);
    assert_eq!(
        s.ask(json!({"kind":"retained","id":"not-a-file","revision":2})),
        Err("invalid_request")
    );
    let state = s
        .command("schedule", json!({"kind":"status"}), Choice::None)
        .unwrap();
    let closed = state["destinations"][0]["history"][0]["location"]
        .as_str()
        .unwrap();
    fs::write(closed, "replaced").unwrap();
    assert_eq!(s.ask(request), Err("invalid_backup"));
}

/// Isolated trials cannot silently become regular synchronized test repositories.
#[test]
fn nested_batch_is_not_a_current_repository() {
    let mut s = Studio::new();
    s.create();
    s.host.set_trial_folder(s.dir.path().join("trials"));
    let plan = s
        .command("trialPreview", json!({"anchor":"2031-02-13"}), Choice::None)
        .unwrap();
    let trial = s
        .command(
            "trialConfirm",
            json!({"token":plan["token"],"acknowledged":true}),
            Choice::None,
        )
        .unwrap();
    assert_eq!(
        s.ask(json!({"kind":"generate","revision":trial["revision"],"anchor":"2031-02-13"})),
        Err("invalid_request")
    );
    assert_eq!(s.state()["topics"], trial["topics"]);
}

/// Truncating a contiguous journal group must not leave a later recurrence on an earlier task.
#[test]
fn missing_final_series_delta_cannot_be_recovered_as_an_ordinary_task() {
    let mut s = Studio::new();
    s.create();
    let topic = s.edit(json!({"kind":"topic","title":"Synthetic"}));
    let task=s.edit(json!({"kind":"task","topicId":topic["topicIds"][0],"action":{"title":"Repeated","planned":[],"due":null}}));
    let intent = json!({"kind":"workflow","feature":"taskflow","edit":{
        "kind":"start","occurrenceId":task["occurrences"][0]["id"],"today":"2028-01-31",
        "rule":{"frequency":"monthly","interval":1,"start":"2028-01-31","weekdays":[],"stop":null,"missed":"one"}
    }});
    s.edit(intent);
    let point = json!({"kind":"point","revision":3,"target":2});
    assert_eq!(s.ask(point.clone()).unwrap()["counts"]["task_series"], 0);
    s.host.close("A");
    let file = s.path();
    {
        let db = Connection::open(&file).unwrap();
        let removed = db
            .execute(
                "DELETE FROM timeline_delta WHERE revision=3 AND entity='task_series'
            AND seq=(SELECT max(seq) FROM timeline_delta WHERE revision=3)",
                [],
            )
            .unwrap();
        assert_eq!(removed, 1);
    }
    let damaged = fs::read(&file).unwrap();
    s.reopen();
    let report = s.ask(json!({"kind":"check","revision":3})).unwrap();
    assert_eq!(report["history"]["gaps"], json!([3]));
    assert_eq!(report["history"]["earliest"], 3);
    assert_eq!(s.ask(point.clone()), Err("history_gap"));
    assert!(fs::read(&file).unwrap() == damaged);
    s.host.close("A");
    // Simulate older v4 receipts. An intact predecessor is still an independent witness.
    Connection::open(&file)
        .unwrap()
        .execute(
            "UPDATE mutation_receipt SET request=json_remove(request,'$.timelineGroupV1')",
            [],
        )
        .unwrap();
    let legacy = fs::read(&file).unwrap();
    s.reopen();
    assert_eq!(
        s.ask(json!({"kind":"check","revision":3})).unwrap()["history"]["gaps"],
        json!([])
    );
    assert_eq!(s.ask(point), Err("history_gap"));
    assert!(fs::read(file).unwrap() == legacy);
}

/// Old full receipts support exact replay. A detached file cannot cross its removed retry history.
#[test]
fn legacy_projection_replay_and_detached_boundaries() {
    let mut s = Studio::new();
    s.create();
    for title in ["Before", "Middle", "Latest"] {
        s.edit(json!({"kind":"topic","title":title}));
    }
    s.host.close("A");
    Connection::open(s.path())
        .unwrap()
        .execute(
            "UPDATE mutation_receipt SET request=json_remove(request,'$.timelineGroupV1')",
            [],
        )
        .unwrap();
    s.reopen();
    let review = s
        .ask(json!({"kind":"point","revision":3,"target":2}))
        .unwrap();
    let destination = s.dir.path().join("Independent.daymark");
    s.recover(&review, &destination).unwrap();
    s.host.close("A");
    s.host
        .dispatch("A", json!({"kind":"open"}), Choice::File(&destination))
        .unwrap();
    let next = s.edit(json!({"kind":"topic","title":"Independent"}));
    assert_eq!(next["revision"], 3);
    let status = s.ask(json!({"kind":"check","revision":3})).unwrap();
    assert_eq!(status["history"]["gaps"], json!([2, 1]));
    assert_eq!(
        s.ask(json!({"kind":"point","revision":3,"target":1})),
        Err("history_gap")
    );
    assert_eq!(
        s.ask(json!({"kind":"point","revision":3,"target":2}))
            .unwrap()["counts"]["topic"],
        2
    );
}
