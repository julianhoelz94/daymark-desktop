//! Exercise trial isolation using disposable local repositories and only synthetic inputs.

use daymark_core::{
    Result, recovery,
    session::{Choice, Sessions},
    storage::Owner,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use tempfile::tempdir;
use uuid::Uuid;

/// Pin a reproducible synthetic input for the generator contract only.
const SEED: &str = "9077d5016bcf7e597a38ab7f7d631869";

/// Use exactly the same host operation route as an active WebView.
fn dispatch(host: &mut Sessions, request: Value) -> Result<Value> {
    host.dispatch("a", request, Choice::None)
}

/// Bind a real repository using a trusted temporary directory.
fn start(root: &Path, path: &Path) -> Sessions {
    let mut host = Sessions::default();
    host.set_trial_folder(root.join("trials"));
    let kind = if path.exists() { "open" } else { "create" };
    host.dispatch("a", json!({"kind":kind}), Choice::File(path))
        .unwrap();
    host
}

/// Build a session-only preview. No files are created by this command.
fn preview(host: &mut Sessions) -> Result<Value> {
    dispatch(
        host,
        json!({"kind":"trialPreview","command":{"anchor":"2028-02-29"}}),
    )
}

/// Review the previous seed without reusing its authority token.
fn replay(host: &mut Sessions, seed: &str) -> Value {
    dispatch(
        host,
        json!({"kind":"trialPreview","command":{"anchor":"2028-02-29","version":1,"seed":seed}}),
    )
    .unwrap()
}

/// Require acknowledgement tied to the exact host-generated preview.
fn confirm(host: &mut Sessions, review: &Value) -> Result<Value> {
    dispatch(
        host,
        json!({"kind":"trialConfirm","command":{"token":review["token"],"acknowledged":true}}),
    )
}

/// Read a reviewed host path for independent on-disk verification.
fn path<'a>(proposal: &'a Value, field: &str) -> &'a Path {
    Path::new(proposal[field].as_str().unwrap())
}

/// Exercise one ordinary user edit on the current identity.
fn edit(host: &mut Sessions, title: &str, revision: u64) -> Value {
    dispatch(
        host,
        json!({"kind":"execute","command":{
            "kind":"topic","version":1,"title":title,"expectedRevision":revision,
            "mutationId":Uuid::new_v4().to_string()
        }}),
    )
    .unwrap()
}

#[test]
fn generator_cannot_consult_storage_or_request_user_inputs() {
    let code = include_str!("../src/session/trial/generate.rs");
    for forbidden in [
        "std::",
        "rusqlite",
        "crate::storage",
        "crate::session",
        "include_bytes!",
        "env!",
        "new_v4",
    ] {
        assert!(!code.contains(forbidden));
    }
}

#[test]
fn reveal_and_cancel_have_no_data_effect_and_tokens_are_window_bound() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("primary.daymark");
    let mut host = Sessions::default();
    assert_eq!(preview(&mut host), Err("host_unavailable"));
    host.set_trial_folder(dir.path().join("trials"));
    assert_eq!(preview(&mut host), Err("no_repository"));
    let mut host = start(dir.path(), &source);
    let before = fs::read(&source).unwrap();
    let first = preview(&mut host).unwrap();
    let second = preview(&mut host).unwrap();
    assert_ne!(first["seed"], second["seed"]);
    assert_ne!(first["token"], second["token"]);
    assert_eq!(confirm(&mut host, &first), Err("preview_required"));
    assert_eq!(confirm(&mut host, &second), Err("preview_required"));
    let third = preview(&mut host).unwrap();
    assert_eq!(
        dispatch(
            &mut host,
            json!({"kind":"trialConfirm","command":{"token":third["token"],"acknowledged":false}})
        ),
        Err("preview_required")
    );
    let cancelled = preview(&mut host).unwrap();
    dispatch(&mut host, json!({"kind":"trialCancel"})).unwrap();
    assert_eq!(confirm(&mut host, &cancelled), Err("preview_required"));
    assert_eq!(
        dispatch(
            &mut host,
            json!({"kind":"trialPreview","command":{"anchor":"2028-02-29","path":"file"}})
        ),
        Err("invalid_request")
    );
    host.attach("a", "b");
    assert_eq!(preview(&mut host), Err("repository_busy"));
    assert_eq!(fs::read(&source).unwrap(), before);
    assert!(!dir.path().join("trials").exists());
}

#[test]
fn verified_copy_preserves_saved_work_and_generates_stable_independent_links() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("source.daymark");
    let mut host = start(dir.path(), &source);
    let fixture = sample();
    let title = fixture["topics"][0]["title"].as_str().unwrap();
    let label = title.to_uppercase().replace(' ', "    ");
    let previous = edit(&mut host, &label, 0);
    let before = fs::read(&source).unwrap();
    let review = replay(&mut host, SEED);
    assert!(!review.to_string().contains(&label));
    let trial = confirm(&mut host, &review).unwrap();
    assert_eq!(confirm(&mut host, &review), Err("preview_required"));
    assert_eq!(preview(&mut host), Err("invalid_request"));
    assert_ne!(trial["repositoryId"], previous["repositoryId"]);
    assert_eq!(trial["topics"][0], previous["topics"][0]);
    assert_eq!(trial["topics"][1]["title"], format!("{title} (2)"));
    assert_eq!(trial["links"][0]["replyId"], trial["replies"][0]["id"]);
    assert_eq!(trial["links"][1]["taskId"], trial["tasks"][1]["id"]);
    assert_ne!(
        trial["meetings"][0]["topicId"],
        trial["tasks"][1]["topicId"]
    );
    assert_eq!(trial["trial"]["initialRevision"], 2);
    assert_eq!(trial["revision"], 2);
    let backup = recovery::preview(path(&review, "backup")).unwrap();
    assert_eq!(backup["repositoryId"], previous["repositoryId"]);
    assert_eq!(backup["counts"]["mutation_receipt"], 1);
    let original = dispatch(&mut host, json!({"kind":"trialReturn"})).unwrap();
    assert_eq!(original["repositoryId"], previous["repositoryId"]);
    let checked = recovery::preview(path(&review, "target")).unwrap();
    assert_ne!(checked["historyId"], backup["historyId"]);
    assert_eq!(checked["counts"]["mutation_receipt"], 0);
    for (table, n) in review["counts"].as_object().unwrap() {
        assert_eq!(
            checked["counts"][table].as_u64().unwrap() - backup["counts"][table].as_u64().unwrap(),
            n.as_u64().unwrap()
        );
    }
    let again = replay(&mut host, SEED);
    let other = confirm(&mut host, &again).unwrap();
    assert_ne!(trial["repositoryId"], other["repositoryId"]);
    for key in [
        "topics",
        "meetings",
        "points",
        "replies",
        "tasks",
        "occurrences",
        "links",
    ] {
        assert_eq!(trial[key], other[key]);
    }
    assert_eq!(before, fs::read(&source).unwrap());
}

#[test]
fn restart_retains_trial_edits_and_rejects_replaced_original() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("main.daymark");
    let mut host = start(dir.path(), &source);
    let review = preview(&mut host).unwrap();
    let trial = confirm(&mut host, &review).unwrap();
    let saved = edit(&mut host, "After trial", 1);
    drop(host);
    let target = path(&review, "target");
    let mut restarted = start(dir.path(), target);
    let current = dispatch(&mut restarted, json!({"kind":"current"})).unwrap();
    assert_eq!(current["trial"], trial["trial"]);
    assert_eq!(current["topics"], saved["topics"]);
    let moved = dir.path().join("moved.daymark");
    fs::rename(&source, &moved).unwrap();
    assert_eq!(
        dispatch(&mut restarted, json!({"kind":"trialReturn"})),
        Err("missing_file")
    );
    drop(Owner::create(&source).unwrap());
    assert_eq!(
        dispatch(&mut restarted, json!({"kind":"trialReturn"})),
        Err("identity_changed")
    );
    assert_eq!(
        dispatch(&mut restarted, json!({"kind":"current"})).unwrap()["repositoryId"],
        trial["repositoryId"]
    );
    fs::remove_file(&source).unwrap();
    fs::rename(&moved, &source).unwrap();
    restarted
        .dispatch("b", json!({"kind":"open"}), Choice::File(&source))
        .unwrap();
    let returned = dispatch(&mut restarted, json!({"kind":"trialReturn"})).unwrap();
    assert_eq!(returned["revision"], 0);
    assert_eq!(recovery::preview(target).unwrap()["revision"], 2);
}

#[test]
fn changed_source_and_failed_backup_cannot_publish_generated_records() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("primary.daymark");
    let mut host = start(dir.path(), &source);
    let stale = preview(&mut host).unwrap();
    edit(&mut host, "Later", 0);
    assert_eq!(confirm(&mut host, &stale), Err("target_changed"));
    assert!(!path(&stale, "backup").exists());
    let review = preview(&mut host).unwrap();
    let before = fs::read(&source).unwrap();
    let backup = path(&review, "backup");
    fs::create_dir(backup.parent().unwrap()).unwrap();
    fs::write(backup, b"keep").unwrap();
    assert_eq!(confirm(&mut host, &review), Err("destination_exists"));
    assert!(!path(&review, "target").exists());
    assert_eq!(fs::read(backup).unwrap(), b"keep");
    assert_eq!(fs::read(&source).unwrap(), before);
    drop(host);
    fs::remove_file(&source).unwrap();
    let mut absent = Sessions::default();
    absent.set_trial_folder(dir.path().join("trials"));
    assert_eq!(
        absent.dispatch("a", json!({"kind":"open"}), Choice::File(&source)),
        Err("missing_file")
    );
    assert_eq!(preview(&mut absent), Err("no_repository"));
    assert!(!source.exists());
}

#[test]
fn mid_transaction_failure_retains_the_original_and_verified_safety_copy_only() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("primary.daymark");
    drop(Owner::create(&source).unwrap());
    let generated = sample();
    // Simulate a collision in the second insert after the first topic succeeded.
    Connection::open(&source)
        .unwrap()
        .execute(
            "INSERT INTO topic(id,title) VALUES (?,'Reserved')",
            [generated["topics"][1]["id"].as_str().unwrap()],
        )
        .unwrap();
    let before = fs::read(&source).unwrap();
    let mut host = start(dir.path(), &source);
    let review = replay(&mut host, SEED);
    assert_eq!(confirm(&mut host, &review), Err("storage_error"));
    assert_eq!(fs::read(&source).unwrap(), before);
    assert_eq!(
        recovery::preview(path(&review, "backup")).unwrap()["counts"]["topic"],
        1
    );
    assert!(!path(&review, "target").exists());
    assert_eq!(fs::read_dir(dir.path().join("trials")).unwrap().count(), 1);
}

/// Learn the deterministic keys without making the generator public.
fn sample() -> Value {
    let dir = tempdir().unwrap();
    let mut host = start(dir.path(), &dir.path().join("control.daymark"));
    let proposal = replay(&mut host, SEED);
    confirm(&mut host, &proposal).unwrap()
}
