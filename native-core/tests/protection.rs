//! Disposable offline protection drills through the same command boundary as the desktop.
use base64::{Engine, engine::general_purpose::STANDARD};
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use std::fs;
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Isolate generated key files and all protected data from the actual desktop.
struct Lab {
    /// Owner lifetimes end before the temporary directory is removed.
    host: Sessions,
    /// Synthetic paths selected by the native chooser.
    root: TempDir,
}

impl Lab {
    /// Start without any repository, saved password, account or remote connection.
    fn new() -> Self {
        Self {
            host: Sessions::default(),
            root: tempdir().unwrap(),
        }
    }

    /// Send a command without disclosing any key, passphrase or selected path.
    fn command(&mut self, operation: Value, file: Option<&str>) -> Result<Value> {
        let path = file.map(|name| self.root.path().join(name));
        self.host.dispatch(
            "A",
            json!({"kind":"protection","command":operation}),
            path.as_deref().map_or(Choice::None, Choice::File),
        )
    }

    /// Drive one real native file selection.
    fn file(&mut self, kind: &str, file: &str) -> Result<Value> {
        self.command(json!({"kind":kind}), Some(file))
    }

    /// Create an encrypted database and choose two independent credentials.
    fn create(&mut self) -> Value {
        self.file("create", "Protected.daymark").unwrap();
        self.file("key", "normal.txt").unwrap();
        self.file("recovery", "recovery.txt").unwrap()
    }

    /// Unlock without access to any previously retained profile state.
    fn fresh(&mut self, file: &str, key: &str) -> Result<Value> {
        self.host = Sessions::default();
        self.file("open", file)?;
        self.command(json!({"kind":"unlock","recovery":true}), Some(key))
    }

    /// Save a generated topic and a fresh revision.
    fn write(&mut self, revision: i64, title: &str) -> Result<Value> {
        let command = json!({"kind":"topic","version":1,"title":title,"expectedRevision":revision,"mutationId":Uuid::new_v4().to_string()});
        self.host.dispatch(
            "A",
            json!({"kind":"execute","command":command}),
            Choice::None,
        )
    }

    /// Start a new rotation without changing the existing committed generation.
    fn rotate(&mut self, revision: i64) {
        self.command(json!({"kind":"rotate","expectedRevision":revision}), None)
            .unwrap();
        self.command(json!({"kind":"key","rotation":true}), Some("next.txt"))
            .unwrap();
    }
}

/// Search every disposable file, including the key files, for literal repository content.
fn assert_private(lab: &Lab, marker: &str) {
    for entry in fs::read_dir(lab.root.path()).unwrap() {
        let bytes = fs::read(entry.unwrap().path()).unwrap();
        assert!(
            !bytes
                .windows(marker.len())
                .any(|part| part == marker.as_bytes())
        );
        assert!(!bytes.starts_with(b"SQLite format 3"));
    }
}

/// Recover from a generated encrypted backup without an account or the ordinary key.
#[test]
fn separate_recovery_and_authenticated_copy_survive_offline() {
    let mut lab = Lab::new();
    let state = lab.create();
    #[cfg(unix)]
    for key in ["normal.txt", "recovery.txt"] {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(lab.root.path().join(key))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0);
    }
    assert_eq!(state["protected"], true);
    assert_eq!(state["hasKeys"], true);
    assert!(!state.to_string().contains("AGE-SECRET"));
    let marker = Uuid::new_v4().to_string();
    let saved = lab.write(0, &marker).unwrap();
    assert_eq!(saved["revision"], 1);
    let body = Uuid::new_v4().to_string();
    let item = json!({"kind":"file","filename":"Image.bin","title":"Specimen","mime":"application/octet-stream","payload":STANDARD.encode(&body)});
    let commit = json!({"version":1,"expectedRevision":1,"kind":"workflow","feature":"resources",
        "mutationId":Uuid::new_v4().to_string(),"edit":{"kind":"add","topicId":saved["topicIds"][0],"items":[item]}});
    let written = lab
        .host
        .dispatch(
            "A",
            json!({"kind":"execute","command":commit}),
            Choice::None,
        )
        .unwrap();
    let attachment = &written["workflows"]["resources"]["items"][0];
    let backup = lab.root.path().join("Backup.daymark");
    let report = lab
        .host
        .dispatch("A", json!({"kind":"backup"}), Choice::File(&backup))
        .unwrap();
    assert_eq!(report["revision"], 2);
    assert_eq!(
        lab.host
            .dispatch("A", json!({"kind":"schedule","command":{}}), Choice::None),
        Err("protected_operation")
    );
    assert_eq!(
        lab.command(json!({"kind":"status"}), None).unwrap(),
        json!({"protected":true,"hasKeys":true})
    );
    assert_private(&lab, &marker);
    let original = lab.fresh("Protected.daymark", "normal.txt").unwrap();
    assert_eq!(original["topics"], saved["topics"]);
    let mut bad = fs::read(&backup).unwrap();
    *bad.last_mut().unwrap() ^= 1;
    fs::write(lab.root.path().join("Corrupt.daymark"), bad).unwrap();
    assert_eq!(
        lab.fresh("Corrupt.daymark", "normal.txt"),
        Err("protection_key")
    );
    assert_eq!(
        lab.fresh("Backup.daymark", "absent.txt"),
        Err("protection_key")
    );
    fs::remove_file(lab.root.path().join("normal.txt")).unwrap();
    let recovered = lab.fresh("Backup.daymark", "recovery.txt").unwrap();
    assert_eq!(recovered["topics"], saved["topics"]);
    let command = json!({"resourceId":attachment["id"],"hash":attachment["hash"]});
    let content = lab
        .host
        .dispatch(
            "A",
            json!({"kind":"resource","command":command}),
            Choice::None,
        )
        .unwrap();
    assert_eq!(content["payload"], STANDARD.encode(&body));
    assert_private(&lab, &body);
    assert_private(&lab, &STANDARD.encode(&body));
    assert_private(&lab, &marker);
}

/// Simulate cancellation, process loss between selections, then explicit key revocation.
#[test]
fn interrupted_rotation_retains_the_original_and_completed_rotation_excludes_the_old_key() {
    let mut lab = Lab::new();
    lab.create();
    lab.write(0, "Sample").unwrap();
    let file = lab.root.path().join("Protected.daymark");
    let prior = fs::read(&file).unwrap();
    fs::write(lab.root.path().join("PreviouslyDownloaded.daymark"), &prior).unwrap();
    lab.host.attach("A", "B");
    assert_eq!(
        lab.command(json!({"kind":"rotate","expectedRevision":1}), None),
        Err("repository_busy")
    );
    lab.host.close("B");
    lab.rotate(1);
    assert_eq!(lab.command(json!({"kind":"cancel"}), None), Ok(Value::Null));
    assert_eq!(fs::read(&file).unwrap(), prior);
    lab.rotate(1);
    assert!(!lab.root.path().join("next.txt").exists());
    lab.fresh("Protected.daymark", "normal.txt").unwrap();
    assert_eq!(fs::read(&file).unwrap(), prior);
    lab.rotate(1);
    let rotation = json!({"kind":"recovery","rotation":true});
    assert_eq!(
        lab.command(rotation.clone(), Some("normal.txt")),
        Err("already_exists")
    );
    assert_eq!(fs::read(&file).unwrap(), prior);
    lab.rotate(1);
    lab.command(rotation, Some("spare.txt")).unwrap();
    let current = fs::read(&file).unwrap();
    assert_ne!(current, prior);
    assert_eq!(
        lab.fresh("Protected.daymark", "recovery.txt"),
        Err("protection_key")
    );
    assert_eq!(fs::read(&file).unwrap(), current);
    assert_eq!(
        lab.fresh("Protected.daymark", "next.txt").unwrap()["revision"],
        1
    );
    assert_eq!(
        lab.fresh("Protected.daymark", "spare.txt").unwrap()["revision"],
        1
    );
    assert_eq!(
        lab.fresh("PreviouslyDownloaded.daymark", "normal.txt")
            .unwrap()["revision"],
        1
    );
}

/// Password protection never removes the independently saved recovery route.
#[test]
fn forgotten_passphrase_recovers_on_a_clean_profile() {
    let mut lab = Lab::new();
    let path = lab.root.path().join("phrase.txt");
    fs::write(&path, Uuid::new_v4().to_string()).unwrap();
    lab.file("create", "Protected.daymark").unwrap();
    lab.file("passphrase", "phrase.txt").unwrap();
    lab.file("key", "normal.txt").unwrap();
    lab.file("recovery", "recovery.txt").unwrap();
    lab.write(0, "Recovered").unwrap();
    let envelope = fs::read(lab.root.path().join("normal.txt")).unwrap();
    assert!(envelope.starts_with(b"age-encryption.org/v1"));
    lab.host = Sessions::default();
    lab.file("open", "Protected.daymark").unwrap();
    lab.file("passphrase", "phrase.txt").unwrap();
    assert_eq!(lab.file("unlock", "normal.txt").unwrap()["revision"], 1);
    fs::write(&path, Uuid::new_v4().to_string()).unwrap();
    lab.host = Sessions::default();
    lab.file("open", "Protected.daymark").unwrap();
    lab.file("passphrase", "phrase.txt").unwrap();
    assert_eq!(lab.file("unlock", "normal.txt"), Err("protection_key"));
    assert_eq!(
        lab.fresh("Protected.daymark", "normal.txt"),
        Err("protection_key")
    );
    assert_eq!(
        lab.fresh("Protected.daymark", "recovery.txt").unwrap()["revision"],
        1
    );
}

/// Plain local use and encrypted backups remain separate choices.
#[test]
fn readable_owner_can_provision_load_and_make_protected_copies() {
    let mut lab = Lab::new();
    let source = lab.root.path().join("Readable.daymark");
    lab.host
        .dispatch("A", json!({"kind":"create"}), Choice::File(&source))
        .unwrap();
    lab.write(0, "Sample").unwrap();
    let transfer = json!({"kind":"convert","expectedRevision":1});
    assert_eq!(
        lab.command(transfer.clone(), Some("Copy.daymark")),
        Err("protection_required")
    );
    lab.command(json!({"kind":"prepare","expectedRevision":1}), None)
        .unwrap();
    lab.file("key", "normal.txt").unwrap();
    let state = lab.file("recovery", "recovery.txt").unwrap();
    assert_eq!(state["protected"], false);
    assert_eq!(state["hasKeys"], true);
    lab.command(transfer.clone(), Some("Copy.daymark")).unwrap();
    assert_eq!(
        lab.command(transfer, Some("Copy.daymark")),
        Err("already_exists")
    );
    assert_eq!(
        lab.fresh("Copy.daymark", "recovery.txt").unwrap()["topics"],
        state["topics"]
    );
    lab.host = Sessions::default();
    let opened = lab
        .host
        .dispatch("A", json!({"kind":"open"}), Choice::File(&source))
        .unwrap();
    assert_eq!(opened["hasKeys"], false);
    lab.command(json!({"kind":"load","expectedRevision":1}), None)
        .unwrap();
    let loaded = lab.file("unlock", "normal.txt").unwrap();
    assert_eq!(loaded["hasKeys"], true);
    assert_eq!(
        lab.command(json!({"kind":"rotate","expectedRevision":1}), None),
        Err("protected_operation")
    );
}

/// Interrupted and forged commands must have no authority over bound files or credentials.
#[test]
fn reject_paths_out_of_sequence_and_cross_window_stale_operations() {
    let mut lab = Lab::new();
    assert_eq!(
        lab.command(json!({"kind":"open","path":"raw"}), None),
        Err("invalid_request")
    );
    assert_eq!(lab.command(json!({"kind":"open"}), None), Ok(Value::Null));
    assert_eq!(lab.file("unlock", "missing"), Err("invalid_request"));
    lab.file("create", "Protected.daymark").unwrap();
    assert_eq!(lab.file("unlock", "missing"), Err("invalid_request"));
    lab.file("create", "Protected.daymark").unwrap();
    lab.file("key", "Protected.daymark").unwrap();
    assert_eq!(lab.file("recovery", "recovery.txt"), Err("unsafe_path"));
    let path = lab.root.path().join("phrase.txt");
    fs::write(path, "short").unwrap();
    lab.file("create", "Protected.daymark").unwrap();
    assert_eq!(lab.file("passphrase", "phrase.txt"), Err("protection_key"));
    lab.create();
    assert_eq!(
        lab.command(json!({"kind":"rotate","expectedRevision":1}), None),
        Err("stale_revision")
    );
    lab.rotate(0);
    lab.write(0, "Newer").unwrap();
    assert_eq!(
        lab.command(
            json!({"kind":"recovery","rotation":true}),
            Some("other.txt")
        ),
        Err("stale_revision")
    );
    assert!(!lab.root.path().join("other.txt").exists());
}
