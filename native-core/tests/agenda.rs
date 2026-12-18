//! Keyboard capture and agenda edits through the native command boundary in a disposable repository.

use daymark_core::{meetings::execute, storage::Owner};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// A disposable meeting with the last acknowledged state available for assertions.
struct Fixture {
    /// A real locked SQLite file.
    owner: Owner,
    /// The latest confirmed workspace.
    data: Value,
    /// Remove files only after dropping the active handle.
    _dir: TempDir,
}

impl Fixture {
    /// Set up two independent topics so agenda links can cross topic boundaries.
    fn open() -> Self {
        let dir = tempdir().unwrap();
        let mut owner = Owner::create(&dir.path().join("agenda.daymark")).unwrap();
        let data = execute(
            owner.connection(false).unwrap(),
            json!({"version":1,"kind":"read"}),
        )
        .unwrap();
        let mut fixture = Self {
            owner,
            data,
            _dir: dir,
        };
        for _ in 0..2 {
            fixture.accept(json!({"kind":"topic","title":Uuid::new_v4().to_string()}));
        }
        fixture
    }

    /// Issue one new write and verify that lost acknowledgement replay is safe.
    fn accept(&mut self, mut command: Value) {
        command["version"] = json!(1);
        command["expectedRevision"] = self.data["revision"].clone();
        command["mutationId"] = json!(Uuid::new_v4().to_string());
        let db = self.owner.connection(true).unwrap();
        self.data = execute(db, command.clone()).unwrap();
        assert_eq!(execute(db, command).unwrap(), self.data);
    }

    /// Submit an agenda edit inside its normal v1 envelope.
    fn edit(&mut self, edit: Value) {
        self.accept(json!({"kind":"agenda","edit":edit}));
    }

    /// Capture today's meeting from the selected topic, supplying no title.
    fn create(&mut self) -> Value {
        self.edit(json!({"kind":"create","topicId":self.data["topicIds"][0],"day":"2032-01-02"}));
        self.data["meetings"][0]["id"].clone()
    }

    /// Rejected drafts leave the last committed version intact.
    fn reject(&mut self, edit: Value, code: &str) {
        let command = json!({"version":1,"expectedRevision":self.data["revision"],"mutationId":Uuid::new_v4().to_string(),"kind":"agenda","edit":edit});
        let db = self.owner.connection(true).unwrap();
        assert_eq!(execute(db, command), Err(code));
        assert_eq!(
            execute(db, json!({"version":1,"kind":"read"})).unwrap(),
            self.data
        );
    }
}

/// A note or decision never answers a question. Empty replies cannot silently erase content.
#[test]
fn two_points_and_two_replies_reopen_with_one_unanswered() {
    let mut f = Fixture::open();
    let meeting = f.create();
    assert_eq!(f.data["meetings"][0]["day"], "2032-01-02");
    assert_eq!(f.data["meetings"][0]["title"], "02.01.2032");
    for title in ["Light", "Focus"] {
        f.edit(json!({"kind":"point","meetingId":meeting,"text":title}));
    }
    let point = f.data["points"][0]["id"].clone();
    let pasted = format!("  First {}\nSecond\n", Uuid::new_v4());
    for text in [&pasted, "Other reply"] {
        f.edit(json!({"kind":"reply","pointId":point,"meetingId":meeting,"text":text}));
    }
    for kind in ["note", "decision"] {
        f.edit(json!({"kind":kind,"meetingId":meeting,"text":format!("独立\n{kind}")}));
    }
    let path = f.owner.path().to_owned();
    drop(f.owner);
    let mut reopened = Owner::open(&path).unwrap();
    let committed = execute(
        reopened.connection(false).unwrap(),
        json!({"version":1,"kind":"read"}),
    )
    .unwrap();
    assert_eq!(committed, f.data);
    assert_eq!(committed["replies"][0]["text"], pasted);
    assert_eq!(committed["replies"][1]["text"], "Other reply");
    assert_eq!(committed["meetings"][0]["note"], "独立\nnote");
    assert_eq!(committed["meetings"][0]["decision"], "独立\ndecision");
    assert_eq!(committed["points"][0]["awaitingReply"], false);
    assert_eq!(committed["points"][1]["awaitingReply"], true);
}

/// Linked replies survive point edits, movement, duplicate labels, reply edits and cross-topic links.
#[test]
fn point_position_and_labels_never_replace_link_identities() {
    let mut f = Fixture::open();
    f.accept(json!({"kind":"task","topicId":f.data["topicIds"][1],"action":{"title":"Discuss"}}));
    let task = f.data["tasks"][0]["id"].clone();
    f.edit(json!({"kind":"create","topicId":f.data["topicIds"][0],"title":"Hafen","day":"2032-02-29","point":{"text":"First","reply":"Original"}}));
    let meeting = f.data["meetings"][0]["id"].clone();
    let point = f.data["points"][0]["id"].clone();
    let reply = f.data["replies"][0]["id"].clone();
    f.accept(json!({"kind":"addAction","meetingId":meeting,"replyId":reply,"action":{"title":"Follow up"}}));
    f.edit(json!({"kind":"point","meetingId":meeting,"text":"Second","agendaTaskId":task}));
    assert_eq!(f.data["links"][1]["kind"], "agenda");
    assert_eq!(f.data["links"][1]["taskId"], task);
    let links = f.data["links"].clone();
    f.edit(json!({"kind":"point","meetingId":meeting,"pointId":point,"text":"Second"}));
    f.edit(json!({"kind":"reply","meetingId":meeting,"pointId":point,"replyId":reply,"text":"Changed\nAgain"}));
    f.edit(json!({"kind":"movePoint","meetingId":meeting,"pointId":point,"direction":"down"}));
    assert_eq!(f.data["points"][1]["id"], point);
    assert_eq!(f.data["points"][1]["text"], "Second");
    assert_eq!(f.data["replies"][0]["text"], "Changed\nAgain");
    assert_eq!(f.data["links"], links);
    let rev = f.data["revision"].clone();
    f.edit(json!({"kind":"movePoint","meetingId":meeting,"pointId":point,"direction":"down"}));
    assert_eq!(f.data["revision"], rev);
    f.edit(json!({"kind":"movePoint","meetingId":meeting,"pointId":point,"direction":"up"}));
    assert_eq!(f.data["points"][0]["id"], point);
    f.reject(
        json!({"kind":"removeReply","meetingId":meeting,"pointId":point,"replyId":reply}),
        "reply_linked",
    );
}

/// A failed or blank write keeps the previous reply. Explicit removal restores pending status.
#[test]
fn failed_save_rolls_back_and_last_reply_removal_restores_unanswered() {
    let mut f = Fixture::open();
    let meeting = f.create();
    f.edit(json!({"kind":"point","meetingId":meeting,"text":"Check"}));
    let point = f.data["points"][0]["id"].clone();
    f.reject(
        json!({"kind":"reply","meetingId":meeting,"pointId":point,"text":" \n "}),
        "invalid_request",
    );
    f.edit(json!({"kind":"reply","meetingId":meeting,"pointId":point,"text":"Saved"}));
    let reply = f.data["replies"][0]["id"].clone();
    let edit = json!({"kind":"reply","meetingId":meeting,"pointId":point,"replyId":reply,"text":"Revised"});
    f.owner.connection(true).unwrap().execute_batch("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON change_record BEGIN SELECT RAISE(ABORT,'synthetic'); END;").unwrap();
    f.reject(edit.clone(), "storage_error");
    f.owner
        .connection(true)
        .unwrap()
        .execute_batch("DROP TRIGGER fail_write")
        .unwrap();
    f.edit(edit);
    f.edit(json!({"kind":"removeReply","meetingId":meeting,"pointId":point,"replyId":reply}));
    assert_eq!(f.data["points"][0]["awaitingReply"], true);
    assert_eq!(f.data["replies"], json!([]));
}

/// The nested boundary checks ownership, date range and all supplied keys before commit.
#[test]
fn malformed_edits_and_mismatched_parent_ids_leave_no_partial_data() {
    let mut f = Fixture::open();
    let meeting = f.create();
    let foreign = Uuid::new_v4().to_string();
    f.edit(json!({"kind":"point","meetingId":meeting,"text":"Check"}));
    let point = f.data["points"][0]["id"].clone();
    for edit in [
        json!({"kind":"note","meetingId":foreign,"text":"Some text"}),
        json!({"kind":"point","meetingId":meeting,"agendaTaskId":foreign,"text":"Check"}),
        json!({"kind":"reply","meetingId":foreign,"pointId":point,"text":"No"}),
        json!({"kind":"removeReply","meetingId":meeting,"pointId":point,"replyId":foreign}),
        json!({"kind":"movePoint","meetingId":meeting,"pointId":foreign,"direction":"up"}),
    ] {
        f.reject(edit, "out_of_scope");
    }
    for edit in [
        json!({"kind":"create","topicId":f.data["topicIds"][0],"day":"2032-01-01","point":{"text":"Hello","path":"oops"}}),
        json!({"kind":"decision","meetingId":meeting,"text":"Yes","path":1}),
        json!({"kind":"movePoint","meetingId":meeting,"pointId":point,"direction":"left"}),
        json!({"kind":"reply","meetingId":meeting,"text":"yes","pointId":null}),
        json!({"kind":"point","meetingId":meeting,"pointId":point,"agendaTaskId":foreign,"text":"Check"}),
        json!({"kind":"erase","meetingId":meeting}),
        json!(null),
    ] {
        f.reject(edit, "invalid_request");
    }
    f.reject(
        json!({"kind":"create","topicId":f.data["topicIds"][0],"day":"2031-02-29"}),
        "invalid_date",
    );
}

/// Unchanged fields do not advance history and removing just one of two answers keeps the point answered.
#[test]
fn unchanged_text_is_a_no_op_and_one_remaining_reply_is_enough() {
    let mut f = Fixture::open();
    let meeting = f.create();
    f.edit(json!({"kind":"point","meetingId":meeting,"text":"First"}));
    let point = f.data["points"][0]["id"].clone();
    for _ in 0..2 {
        f.edit(json!({"kind":"reply","meetingId":meeting,"pointId":point,"text":"Yes"}));
    }
    let reply = f.data["replies"][0]["id"].clone();
    let before = f.data.clone();
    f.edit(json!({"kind":"note","meetingId":meeting,"text":""}));
    f.edit(json!({"kind":"point","meetingId":meeting,"pointId":point,"text":"First"}));
    f.edit(
        json!({"kind":"reply","meetingId":meeting,"pointId":point,"replyId":reply,"text":"Yes"}),
    );
    assert_eq!(f.data, before);
    f.edit(json!({"kind":"removeReply","meetingId":meeting,"pointId":point,"replyId":reply}));
    assert_eq!(f.data["replies"].as_array().unwrap().len(), 1);
    assert_eq!(f.data["points"][0]["awaitingReply"], false);
    f.reject(
        json!({"kind":"point","meetingId":Uuid::new_v4().to_string(),"text":"Foreign"}),
        "out_of_scope",
    );
}
