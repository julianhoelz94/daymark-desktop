//! Reversed moves and cross-device reminder ownership through real offline session commands.
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use std::path::Path;
use tempfile::tempdir;
use uuid::Uuid;

/// A disposable installation retains its device identity when the file moves away and back.
#[derive(Default)]
struct Window {
    /// Local session registry.
    host: Sessions,
    /// Last acknowledged snapshot.
    state: Value,
}

impl Window {
    /// Create or open the shared synthetic file while the other installation is closed.
    fn file(&mut self, kind: &str, path: &Path) {
        self.state = self
            .host
            .dispatch("main", json!({"kind":kind}), Choice::File(path))
            .unwrap();
    }

    /// Submit a new mutation against the last committed version. Failures retain that version.
    fn send(&mut self, mut command: Value) -> Result<()> {
        command["version"] = json!(1);
        command["mutationId"] = json!(Uuid::new_v4().to_string());
        command["expectedRevision"] = self.state["revision"].clone();
        self.state = self.host.dispatch(
            "main",
            json!({"kind":"execute","command":command}),
            Choice::None,
        )?;
        Ok(())
    }

    /// Target the same workflow dispatcher as the desktop.
    fn edit(&mut self, feature: &str, edit: Value) -> Result<()> {
        self.send(json!({"kind":"workflow","feature":feature,"edit":edit}))
    }

    /// Review one action at the current revision, then submit that same reversal independently.
    fn check_undo(&mut self, revision: i64, allowed: bool) {
        let command = json!({"kind":"timelineReview","version":1,"expectedRevision":self.state["revision"],
          "query":{"kind":"compare","revision":revision}});
        let review = self
            .host
            .dispatch(
                "main",
                json!({"kind":"execute","command":command}),
                Choice::None,
            )
            .unwrap();
        assert_eq!(review["canUndo"], allowed);
        let result = self.edit("timeline", json!({"kind":"undo","revision":revision}));
        assert_eq!(
            result,
            if allowed {
                Ok(())
            } else {
                Err("timeline_conflict")
            }
        );
    }

    /// Generate a Monday assignment in a new topic.
    fn plan(&mut self, path: &Path) {
        self.file("create", path);
        self.send(json!({"kind":"topic","title":"Studio"})).unwrap();
        self.send(
            json!({"kind":"task","topicId":self.state["topicIds"][0],"action":{
            "title":"Send proof","planned":["2028-01-03"]}}),
        )
        .unwrap();
    }

    /// Move the single visible plan, keeping the occurrence identity.
    fn reschedule(&mut self, to: &str) {
        let row = &self.state["occurrences"][0];
        self.send(
            json!({"kind":"move","occurrenceId":row["id"],"taskId":row["taskId"],
            "from":row["planned"][0],"to":to}),
        )
        .unwrap();
    }

    /// Change the designated device through the ordinary reminder command.
    fn remind(&mut self, mode: &str) {
        self.edit("timebook", json!({"kind":"remind","mode":mode}))
            .unwrap();
    }
}

/// A live second move blocks the first until its own inverse is committed.
#[test]
fn reverse_two_moves_in_order() {
    let dir = tempdir().unwrap();
    let mut window = Window::default();
    window.plan(&dir.path().join("plans.daymark"));
    let initial = window.state["occurrences"].clone();
    window.reschedule("2028-01-04");
    window.reschedule("2028-01-05");
    window.check_undo(3, false);
    window.check_undo(4, true);
    window.check_undo(3, true);
    assert_eq!(window.state["occurrences"], initial);
    window.check_undo(3, false);
}

/// Protect a successor's later edits while allowing clean recovery after reversing them.
#[test]
fn restore_recycled_occurrence_after_reversing_successor_edits() {
    let dir = tempdir().unwrap();
    let mut window = Window::default();
    window.plan(&dir.path().join("series.daymark"));
    let id = window.state["occurrences"][0]["id"].clone();
    window.edit("taskflow",json!({"kind":"start","occurrenceId":id,"today":"2028-01-03","rule":{
        "frequency":"weekly","interval":1,"start":"2028-01-03","weekdays":[],"stop":null,"missed":"one"}})).unwrap();
    let original = window.state["occurrences"].clone();
    window
        .edit(
            "taskflow",
            json!({"kind":"transition","occurrenceId":id,"target":"delete",
        "scope":"one","reviewed":[],"today":"2028-01-03"}),
        )
        .unwrap();
    assert_eq!(window.state["workflows"]["timeline"]["bin"][0]["id"], id);
    window.reschedule("2028-01-11");
    window.check_undo(4, false);
    window.check_undo(5, true);
    assert_eq!(
        window.state["occurrences"][0]["planned"],
        json!(["2028-01-10"])
    );
    window.check_undo(4, true);
    assert_eq!(window.state["occurrences"], original);
    assert_eq!(window.state["workflows"]["timeline"]["bin"], json!([]));
}

/// Undoing a previous opt-out may not silently designate a second installation.
#[test]
fn newer_device_keeps_the_only_reminder_claim() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("hours.daymark");
    let mut a = Window::default();
    let mut b = Window::default();
    a.file("create", &path);
    a.remind("evening");
    a.remind("off");
    a.host.close("main");
    b.file("open", &path);
    b.remind("morning");
    b.check_undo(2, false);
    b.edit(
        "timebook",
        json!({"kind":"claim","day":"2028-02-01","mode":"morning"}),
    )
    .unwrap();
    assert_eq!(b.state["workflows"]["timebook"]["elsewhere"], false);
    b.host.close("main");
    a.file("open", &path);
    assert_eq!(a.state["workflows"]["timebook"]["mode"], "off");
    assert_eq!(a.state["workflows"]["timebook"]["elsewhere"], true);
    assert_eq!(
        a.edit(
            "timebook",
            json!({"kind":"claim","day":"2028-02-01","mode":"evening"})
        ),
        Err("out_of_scope")
    );
    a.check_undo(3, true);
    a.check_undo(2, true);
    assert_eq!(a.state["workflows"]["timebook"]["mode"], "evening");
}

/// Reversing a legitimate device switch removes the new owner and restores the old one together.
#[test]
fn undo_device_handoff_as_one_group() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("handoff.daymark");
    let mut a = Window::default();
    let mut b = Window::default();
    a.file("create", &path);
    a.remind("morning");
    a.host.close("main");
    b.file("open", &path);
    b.remind("evening");
    b.check_undo(2, true);
    assert_eq!(b.state["workflows"]["timebook"]["mode"], "off");
    assert_eq!(b.state["workflows"]["timebook"]["elsewhere"], true);
    b.host.close("main");
    a.file("open", &path);
    assert_eq!(a.state["workflows"]["timebook"]["mode"], "morning");
    assert_eq!(a.state["workflows"]["timebook"]["elsewhere"], false);
}
