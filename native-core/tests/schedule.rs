//! Exercise #27 through the actual device session, synthetic clocks and temporary destinations.

use daymark_core::{
    Result, recovery,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Milliseconds in an elapsed UTC day.
const DAY: u64 = 86_400_000;

/// All paths in these tests belong to a disposable device and a synthetic repository.
struct Device {
    /// Temporary lifetime held through every simulated restart.
    dir: TempDir,
    /// Sole active window on this device.
    host: Sessions,
}

impl Device {
    /// Initialize an empty working file and automatic local policy.
    fn new() -> Self {
        let dir = tempdir().unwrap();
        let mut host = Sessions::default();
        host.set_backup_folder(dir.path().join("settings"));
        host.dispatch(
            "A",
            json!({"kind":"create"}),
            Choice::File(&dir.path().join("live.daymark")),
        )
        .unwrap();
        Self { dir, host }
    }

    /// Simulate an application restart on the same device.
    fn restart(&mut self) {
        self.host = Sessions::default();
        self.host
            .set_backup_folder(self.dir.path().join("settings"));
        self.host
            .dispatch(
                "A",
                json!({"kind":"open"}),
                Choice::File(&self.dir.path().join("live.daymark")),
            )
            .unwrap();
    }

    /// An actual user commit, never a renderer-supplied timestamp or target path.
    fn edit(&mut self, revision: u64) -> Value {
        self.host.dispatch("A",json!({"kind":"execute","command":{
            "kind":"topic","version":1,"expectedRevision":revision,"title":format!("Synthetic {revision}"),
            "mutationId":Uuid::new_v4().to_string()
        }}),Choice::None).unwrap()
    }

    /// Query or adjust the current repository through the same command envelope as the UI.
    fn command(&mut self, command: Value) -> Result<Value> {
        self.host.dispatch(
            "A",
            json!({"kind":"schedule","command":command}),
            Choice::None,
        )
    }

    /// One target's independently recorded status.
    fn target(&mut self, index: usize) -> Value {
        self.command(json!({"kind":"status"})).unwrap()["destinations"][index].clone()
    }

    /// Locate the sole private settings file for crash injection tests.
    fn catalog(&self) -> PathBuf {
        self.dir
            .path()
            .join("settings")
            .read_dir()
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path()
            .join("schedule.json")
    }

    /// Enroll an existing temporary directory through the trusted dialog result.
    fn drive(&mut self) -> PathBuf {
        let folder = self.dir.path().join("usb");
        fs::create_dir(&folder).unwrap();
        self.host
            .dispatch("A", json!({"kind":"addDestination"}), Choice::File(&folder))
            .unwrap();
        folder
    }
}

/// Select only exact persisted version names from a host report.
fn path(version: &Value) -> &Path {
    Path::new(version["location"].as_str().unwrap())
}

#[test]
fn catches_up_on_open_and_restores_verified_changes_on_a_clean_profile() {
    let mut device = Device::new();
    let local = device.target(0);
    assert_eq!(
        local["policy"],
        json!({"intervalHours":24,"daily":14,"weekly":8,"monthly":12})
    );
    assert!(local["history"].as_array().unwrap().is_empty());
    let saved = device.edit(0);
    let time = local["next"].as_u64().unwrap();
    device.host.tick_schedules_at(time - 1);
    assert_eq!(device.target(0), local);
    // Simulate several days with no app running by moving only the saved deadline.
    let catalog = device.catalog();
    let mut prior: Value = serde_json::from_slice(&fs::read(&catalog).unwrap()).unwrap();
    prior[0]["next"] = json!(time - 10 * DAY);
    fs::write(catalog, prior.to_string()).unwrap();
    device.restart();
    let current = device.target(0);
    let version = &current["history"][0];
    assert_eq!(version["revision"], 1);
    assert_eq!(version["manual"], false);
    let copy = tempdir().unwrap();
    let input = path(version);
    let review = recovery::preview(input).unwrap();
    let independent = recovery::independent_copy(
        input,
        review["token"].as_str().unwrap(),
        &copy.path().join("copy.daymark"),
    )
    .unwrap();
    assert_ne!(independent["repositoryId"], saved["repositoryId"]);
    assert_eq!(independent["revision"], saved["revision"]);
    let next = current["next"].as_u64().unwrap();
    for at in [next + 55 * DAY, next + 55 * DAY, next - 3_600_000] {
        device.host.tick_schedules_at(at);
    }
    assert_eq!(device.target(0)["history"], current["history"]);
}

#[test]
fn unplugging_then_switching_volumes_preserves_prior_versions_and_local_edits() {
    let mut device = Device::new();
    let usb = device.drive();
    let away = device.dir.path().join("detached");
    device.edit(0);
    let now = device.target(0)["next"].as_u64().unwrap();
    device.host.tick_schedules_at(now);
    let prior = device.target(1);
    let first = path(&prior["history"][0]);
    let bytes = fs::read(first).unwrap();
    fs::rename(&usb, &away).unwrap();
    device.edit(1);
    device.host.tick_schedules_at(now + DAY);
    let offline = device.target(1);
    assert_eq!(offline["pending"], 2);
    assert_eq!(offline["failure"], "destination_unavailable");
    assert_eq!(device.target(0)["history"][0]["revision"], 2);
    assert!(!usb.exists());
    fs::create_dir(&usb).unwrap();
    device.restart();
    assert_eq!(usb.read_dir().unwrap().count(), 0);
    fs::remove_dir(&usb).unwrap();
    fs::rename(&away, &usb).unwrap();
    device.host.tick_schedules();
    device.host.tick_schedules();
    let restored = device.target(1);
    assert_eq!(restored["history"].as_array().unwrap().len(), 2);
    assert!(restored["failure"].is_null());
    assert!(restored["pending"].is_null());
    assert_eq!(fs::read(first).unwrap(), bytes);
    assert_eq!(
        path(&restored["history"][0]).parent().unwrap(),
        usb.canonicalize().unwrap()
    );
    assert_eq!(
        fs::read(path(&restored["history"][0])).unwrap(),
        fs::read(path(&device.target(0)["history"][0])).unwrap()
    );
}

#[test]
fn failed_rotation_never_deletes_the_last_verified_or_unmanaged_copy() {
    let mut device = Device::new();
    let initial = device.target(0);
    let id = &initial["id"];
    let t = initial["next"].as_u64().unwrap();
    for rev in 0..3 {
        device.edit(rev);
        device.host.tick_schedules_at(t + rev * DAY);
    }
    let old = device.target(0);
    let newest = path(&old["history"][0]);
    let prior = path(&old["history"][1]);
    let pinned = path(&old["history"][2]);
    let unmanaged = newest.with_file_name("Daymark-safety-unmanaged.daymark-backup");
    fs::copy(newest, &unmanaged).unwrap();
    device
        .command(json!({"kind":"pin","id":id,"version":old["history"][2]["id"],"pinned":true}))
        .unwrap();
    let bytes = fs::read(newest).unwrap();
    fs::write(newest, b"corrupt").unwrap();
    let update = json!({"kind":"configure","id":id,"policy":{
        "intervalHours":8,"daily":1,"weekly":0,"monthly":0
    }});
    let rejected = device.command(update.clone()).unwrap();
    assert_eq!(rejected["destinations"][0]["failure"], "invalid_backup");
    assert!(prior.is_file());
    fs::write(newest, bytes).unwrap();
    // Resume an interrupted rotation after the obsolete file already left the disk.
    fs::remove_file(prior).unwrap();
    device.restart();
    let rotated = device.target(0);
    assert_eq!(rotated["history"].as_array().unwrap().len(), 2);
    assert!(rotated["failure"].is_null());
    assert!(pinned.is_file());
    assert!(unmanaged.is_file());
    device
        .command(json!({"kind":"pin","id":id,"version":old["history"][2]["id"],"pinned":false}))
        .unwrap();
    device.command(update).unwrap();
    assert!(!pinned.exists());
    assert!(newest.is_file());
}

#[test]
fn manual_versions_survive_retention_and_removing_a_target_cancels_pending_delivery() {
    let mut device = Device::new();
    let usb = device.drive();
    let id = device.target(1)["id"].clone();
    device.edit(0);
    let manual = json!({"kind":"manual","id":id});
    device.command(manual.clone()).unwrap();
    let t = device.target(1)["next"].as_u64().unwrap();
    device.edit(1);
    device.host.tick_schedules_at(t);
    let entries = device.target(1)["history"].clone();
    assert_eq!(entries[1]["manual"], true);
    assert_eq!(entries[0]["manual"], false);
    let away = device.dir.path().join("disconnected");
    fs::rename(&usb, &away).unwrap();
    device.command(manual).unwrap();
    assert_eq!(device.target(1)["pending"], 2);
    device.command(json!({"kind":"remove","id":id})).unwrap();
    fs::rename(&away, &usb).unwrap();
    device.restart();
    assert!(device.target(1).is_null());
    assert!(path(&entries[1]).exists());
    assert_eq!(usb.read_dir().unwrap().count(), 3);
}

#[test]
fn schedule_payloads_and_destinations_are_scoped_to_native_ownership() {
    let mut device = Device::new();
    let initial = device.target(0);
    let id = &initial["id"];
    let folder = PathBuf::from(initial["location"].as_str().unwrap());
    assert_eq!(
        device
            .host
            .dispatch("A", json!({"kind":"addDestination"}), Choice::File(&folder)),
        Err("unsafe_path")
    );
    for request in [
        json!({"kind":"status","path":"untargeted"}),
        json!({"kind":"configure","id":id,"policy":{"intervalHours":0,"daily":1,"weekly":1,"monthly":1}}),
        json!({"kind":"pin","id":id,"version":"made-up","pinned":false}),
        json!({"kind":"manual","id":"other"}),
        json!({"kind":"remove","id":"other"}),
    ] {
        assert_eq!(device.command(request), Err("invalid_request"));
    }
    assert_eq!(device.target(0), initial);
    device.command(json!({"kind":"remove","id":id})).unwrap();
    device.restart();
    assert!(device.target(0).is_null());
}

/// A lost acknowledgement and a damaged queue cannot lead to duplicate or unverified delivery.
#[test]
fn resume_after_publication_or_interrupted_copy_is_idempotent() {
    let mut device = Device::new();
    let usb = device.drive();
    let moved = device.dir.path().join("unplugged");
    device.edit(0);
    let time = device.target(0)["next"].as_u64().unwrap();
    fs::rename(&usb, &moved).unwrap();
    device.host.tick_schedules_at(time);
    let catalog = device.catalog();
    let bytes = fs::read(&catalog).unwrap();
    let journal: Value = serde_json::from_slice(&bytes).unwrap();
    let id = journal[1]["pending"]["id"].as_str().unwrap();
    let queue = catalog
        .parent()
        .unwrap()
        .join(format!("pending-{id}.daymark-backup"));
    let exact = fs::read(&queue).unwrap();
    fs::write(&queue, b"partial").unwrap();
    fs::rename(&moved, &usb).unwrap();
    device.host.tick_schedules_at(time);
    assert_eq!(device.target(1)["failure"], "invalid_backup");
    assert_eq!(usb.read_dir().unwrap().count(), 1);
    fs::write(&queue, &exact).unwrap();
    device.host.tick_schedules_at(time);
    let delivered = device.target(1);
    let installed = path(&delivered["history"][0]);
    assert_eq!(fs::read(installed).unwrap(), exact);
    assert!(!queue.exists());
    // Simulate process loss immediately after a complete copy, before the local acknowledgement.
    fs::write(&catalog, bytes).unwrap();
    fs::write(&queue, &exact).unwrap();
    device.restart();
    assert_eq!(device.target(1)["history"], delivered["history"]);
    assert!(!queue.exists());
    assert_eq!(usb.read_dir().unwrap().count(), 2);
}

#[test]
fn old_pending_and_current_missed_work_are_both_protected_without_gratuitous_copies() {
    let mut device = Device::new();
    let usb = device.drive();
    let moved = device.dir.path().join("away");
    let time = device.target(0)["next"].as_u64().unwrap();
    fs::rename(&usb, &moved).unwrap();
    device.edit(0);
    device.host.tick_schedules_at(time);
    device.edit(1);
    device.edit(2);
    device.host.tick_schedules_at(time + 3 * DAY);
    fs::rename(&moved, &usb).unwrap();
    device.host.tick_schedules_at(time + 4 * DAY);
    let recovered = device.target(1);
    assert_eq!(recovered["history"][0]["revision"], 3);
    assert_eq!(recovered["history"][1]["revision"], 1);
    assert_eq!(recovered["history"].as_array().unwrap().len(), 2);
    device.host.tick_schedules_at(time + 4 * DAY);
    assert_eq!(device.target(1), recovered);
}

#[test]
fn a_modified_private_catalog_cannot_redirect_ownership_outside_the_folder() {
    let mut device = Device::new();
    let catalog = device.catalog();
    let mut journal: Value = serde_json::from_slice(&fs::read(&catalog).unwrap()).unwrap();
    journal[0]["id"] = json!("../another-device");
    fs::write(&catalog, journal.to_string()).unwrap();
    assert_eq!(
        device.command(json!({"kind":"status"})),
        Err("schedule_unavailable")
    );
    assert_eq!(device.edit(0)["revision"], 1);
}
