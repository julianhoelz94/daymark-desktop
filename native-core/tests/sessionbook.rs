//! Agenda catalogue, deliberate postponement and finite schedules in a disposable repository.

use daymark_core::{meetings::execute, storage::Owner};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};
use uuid::Uuid;

/// Real transactions with independent topic and meeting identities.
struct Book {
    /// File lock drops before the temporary directory.
    owner: Owner,
    /// Last acknowledged version.
    data: Value,
    /// Temporary repository lifetime.
    _dir: TempDir,
}

impl Book {
    /// Start with two indistinguishable labels in different topics.
    fn open() -> Self {
        let dir = tempdir().unwrap();
        let owner = Owner::create(&dir.path().join("agenda.daymark")).unwrap();
        let mut book = Self {
            owner,
            data: json!({"revision":0}),
            _dir: dir,
        };
        for _ in 0..2 {
            book.write(json!({"kind":"topic","title":Uuid::new_v4().to_string()}));
        }
        book
    }

    /// Build a repeatable intent before a competing write.
    fn request(&self, mut body: Value) -> Value {
        body["version"] = json!(1);
        body["expectedRevision"] = self.data["revision"].clone();
        body["mutationId"] = json!(Uuid::new_v4().to_string());
        body
    }

    /// Replay every successful intent as though its acknowledgment was lost.
    fn write(&mut self, body: Value) {
        let request = self.request(body);
        let db = self.owner.connection(true).unwrap();
        self.data = execute(db, request.clone()).unwrap();
        assert_eq!(execute(db, request).unwrap(), self.data);
    }

    /// Exercise the normal workflow boundary.
    fn edit(&mut self, edit: Value) {
        self.write(envelope(edit));
    }

    /// The entire rejected batch, including new meetings, must roll back.
    fn reject(&mut self, edit: Value, error: &str) {
        let request = self.request(envelope(edit));
        let db = self.owner.connection(true).unwrap();
        assert_eq!(execute(db, request), Err(error));
        assert_eq!(
            execute(db, json!({"version":1,"kind":"read"})).unwrap(),
            self.data
        );
    }

    /// Return the saved catalogue and history, never a renderer cache.
    fn view(&self) -> &Value {
        &self.data["workflows"]["sessionbook"]
    }

    /// Start a dated meeting and capture three unanswered questions.
    fn meeting(&mut self) -> Value {
        self.write(json!({"kind":"agenda","edit":{"kind":"create","topicId":self.data["topicIds"][0],"day":"2032-01-31","title":"Meeting"}}));
        let id = self.data["meetings"][0]["id"].clone();
        for title in ["Α", "Б", "文"] {
            self.write(
                json!({"kind":"agenda","edit":{"kind":"point","meetingId":id,"text":title}}),
            );
        }
        id
    }
}

/// Wrap one edit without accepting custom SQL or paths.
fn envelope(edit: Value) -> Value {
    json!({"kind":"workflow","feature":"sessionbook","edit":edit})
}

/// A reusable question with an independent category.
fn template(title: &str) -> Value {
    json!({"kind":"template","title":title,"category":"Print","guidance":"Papier prüfen\n見本"})
}

/// Invalid rows stay isolated, and the historical version survives later edits.
#[test]
fn catalogue_versions_are_independent_of_discussions() {
    let mut b = Book::open();
    assert_eq!(b.view()["templates"], json!([]));
    b.edit(template("海"));
    let first = b.view()["templates"][0]["id"].clone();
    b.edit(template("紙"));
    let second = b.view()["templates"][1]["id"].clone();
    b.reject(template("\t"), "invalid_request");
    b.reject(
        json!({"kind":"archive","templateId":first,"path":1}),
        "invalid_request",
    );
    let up = json!({"kind":"moveTemplate","templateId":second,"direction":"up"});
    b.edit(up.clone());
    let sorted = b.data.clone();
    b.edit(up);
    assert_eq!(b.data, sorted);
    assert_eq!(b.view()["templates"][0]["id"], second);
    b.edit(json!({"kind":"moveTemplate","templateId":second,"direction":"down"}));
    let m = b.meeting();
    let accept = json!({"kind":"suggest","meetingId":m,"templateId":first});
    b.edit(accept.clone());
    let original = b.view()["citations"].clone();
    assert_eq!(original[0]["version"], 1);
    assert_eq!(original[0]["title"], "海");
    assert_eq!(original[0]["guidance"], "Papier prüfen\n見本");
    let revised = json!({"kind":"template","templateId":first,"title":"Changed","category":"","guidance":"Revised"});
    b.edit(revised.clone());
    b.edit(revised);
    assert_eq!(b.view()["templates"][0]["version"], 2);
    b.edit(json!({"kind":"archive","templateId":first}));
    b.reject(accept, "out_of_scope");
    assert_eq!(b.view()["citations"], original);
    let db = b.owner.connection(true).unwrap();
    db.execute("INSERT INTO agenda_template(id,title,guidance,category,position) VALUES(?, 'bad',char(9),'',3)",[Uuid::new_v4().to_string()]).unwrap();
    let data = execute(db, json!({"version":1,"kind":"read"})).unwrap();
    assert_eq!(
        data["workflows"]["sessionbook"]["templates"],
        b.view()["templates"]
    );
}

/// A task selection uses one exact open task in the meeting's current topic.
#[test]
fn duplicate_names_and_stale_suggestions_cannot_redirect_a_link() {
    let mut b = Book::open();
    let m = b.meeting();
    for index in [0, 1, 0] {
        b.write(json!({"kind":"task","topicId":b.data["topicIds"][index],"action":{"title":"海"}}));
    }
    let add = |id: &Value| json!({"kind":"suggest","meetingId":m,"taskId":id});
    b.reject(add(&b.data["tasks"][1]["id"]), "out_of_scope");
    let task = b.data["tasks"][2]["id"].clone();
    b.edit(add(&task));
    assert_eq!(b.data["links"].as_array().unwrap().len(), 1);
    assert_eq!(b.data["links"][0]["taskId"], task);
    assert_eq!(b.data["links"][0]["kind"], "agenda");
    for status in ["completed", "not_relevant"] {
        let db = b.owner.connection(true).unwrap();
        db.execute("UPDATE occurrence SET status=?", [status])
            .unwrap();
        b.data = execute(db, json!({"version":1,"kind":"read"})).unwrap();
        b.reject(add(&task), "out_of_scope");
    }
}

/// Review a competing reply before allowing a subset into a newly created destination.
#[test]
fn postponed_selection_and_creation_are_atomic() {
    let mut b = Book::open();
    let m = b.meeting();
    let first = b.data["points"][0]["id"].clone();
    let second = b.data["points"][1]["id"].clone();
    let mut carry = json!({"kind":"postpone","meetingId":m,"create":{"title":"Meeting","day":"2032-02-02","topicId":b.data["topicIds"][0]},"points":[{"pointId":first,"includeAnswered":false},{"pointId":second,"includeAnswered":false}]});
    let prior = b.request(envelope(carry.clone()));
    b.write(json!({"kind":"agenda","edit":{"kind":"reply","pointId":second,"meetingId":m,"text":"Late"}}));
    assert_eq!(
        execute(b.owner.connection(true).unwrap(), prior),
        Err("stale_revision")
    );
    b.reject(carry.clone(), "answered_point");
    carry["points"][1]["includeAnswered"] = json!(true);
    b.edit(carry.clone());
    assert_eq!(b.data["points"].as_array().unwrap().len(), 5);
    assert_eq!(b.data["replies"][0]["pointId"], second);
    let dest = b.data["meetings"][1]["id"].clone();
    assert_eq!(b.view()["origins"][0]["sourceId"], first);
    carry.as_object_mut().unwrap().remove("create");
    for target in [dest, m.clone(), json!(Uuid::new_v4().to_string())] {
        carry["destinationId"] = target;
        b.reject(carry.clone(), "invalid_selection");
    }
    carry["points"] = json!([]);
    b.reject(carry, "invalid_selection");
}

/// A single rescheduled occurrence keeps its identity and every task relationship.
#[test]
fn anchored_schedule_skips_dates_and_never_copies_notes_or_links() {
    let mut b = Book::open();
    let m = b.meeting();
    let question = b.data["points"][0]["id"].clone();
    b.write(json!({"kind":"agenda","edit":{"kind":"reply","pointId":question,"meetingId":m,"text":"Confirmed"}}));
    b.write(json!({"kind":"addAction","replyId":b.data["replies"][0]["id"],"meetingId":m,"action":{"title":"海","planned":["2032-02-01"],"due":"2032-02-02"}}));
    let original = b.data.clone();
    let series = json!({"kind":"repeat","meetingId":m,"cadence":"monthly","dates":["2032-02-29","2032-04-30"]});
    b.reject(
        json!({"kind":"repeat","meetingId":m,"cadence":"monthly","dates":["2032-03-29"]}),
        "invalid_date",
    );
    b.edit(series.clone());
    b.reject(series, "invalid_selection");
    let links = b.view()["series"].clone();
    assert_eq!(links.as_array().unwrap().len(), 3);
    b.edit(json!({"kind":"reschedule","meetingId":m,"day":"2032-02-04"}));
    assert_eq!(b.view()["series"], links);
    assert_eq!(b.data["meetings"][0]["id"], m);
    assert_eq!(b.data["meetings"][0]["day"], "2032-02-04");
    assert_eq!(b.data["meetings"][2]["day"], "2032-04-30");
    for field in ["links", "occurrences", "points", "replies"] {
        assert_eq!(b.data[field], original[field]);
    }
}

/// Trace the real SQLite statements, distinguishing the ordinary projection from suggestion resolution.
#[test]
fn empty_meeting_uses_no_suggestion_queries() {
    use rusqlite::trace::{TraceEvent, TraceEventCodes};
    use std::sync::atomic::{AtomicUsize, Ordering};
    /// A positive control proves this trace is installed during command execution.
    static LOOKUPS: AtomicUsize = AtomicUsize::new(0);
    let mut b = Book::open();
    b.edit(template("海"));
    let template = b.view()["templates"][0]["id"].clone();
    b.owner
        .connection(true)
        .unwrap()
        .trace_v2(
            TraceEventCodes::SQLITE_TRACE_PROFILE,
            Some(|event: TraceEvent<'_>| {
                if let TraceEvent::Profile(statement, _) = event {
                    let sql = statement.sql();
                    if sql.starts_with("SELECT id,title,guidance,category,version,archived FROM agenda_template WHERE id=?")
                        || sql.contains("FROM task t JOIN meeting m")
                    {
                        LOOKUPS.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }),
        )
        .unwrap();
    b.write(json!({"kind":"agenda","edit":{"kind":"create","topicId":b.data["topicIds"][0],"day":"2032-01-31"}}));
    assert_eq!(b.data["points"], json!([]));
    assert_eq!(LOOKUPS.load(Ordering::Relaxed), 0);
    b.edit(json!({"kind":"suggest","meetingId":b.data["meetings"][0]["id"],"templateId":template}));
    assert_eq!(LOOKUPS.load(Ordering::Relaxed), 1);
}

/// Confirm a weekly series and skip a date. Neither completion nor deletion can be ignored.
#[test]
fn weekly_members_are_independent_and_closed_destinations_are_rejected() {
    let mut b = Book::open();
    let m = b.meeting();
    let point = b.data["points"][0]["id"].clone();
    b.edit(json!({"kind":"repeat","cadence":"weekly","meetingId":m,"dates":["2032-02-07","2032-02-21","2032-02-28"]}));
    let second = b.data["meetings"][1]["id"].clone();
    let third = b.data["meetings"][2]["id"].clone();
    let fourth = b.data["meetings"][3]["id"].clone();
    let db = b.owner.connection(true).unwrap();
    db.execute(
        "INSERT INTO reply(id,point_id,text) VALUES(?,?,char(9,10,160))",
        [Uuid::new_v4().to_string().as_str(), point.as_str().unwrap()],
    )
    .unwrap();
    let carry = |target: &Value| json!({"kind":"postpone","meetingId":m,"destinationId":target,"points":[{"pointId":point,"includeAnswered":false}]});
    b.edit(carry(&second));
    assert_eq!(b.data["points"].as_array().unwrap().len(), 4);
    let copy = b.view()["origins"][0]["pointId"].clone();
    b.reject(json!({"kind":"postpone","meetingId":second,"destinationId":m,"points":[{"pointId":copy,"includeAnswered":false}]}),"invalid_selection");
    for (kind, target) in [("complete", third), ("deleteMeeting", fourth)] {
        b.write(
            json!({"kind":"workflow","feature":"timeline","edit":{"kind":kind,"meetingId":target}}),
        );
        b.reject(carry(&target), "invalid_selection");
    }
}

/// A malformed payload cannot smuggle an unrelated item or create a partial series.
#[test]
fn malformed_and_repeated_choices_rollback() {
    let mut b = Book::open();
    let m = b.meeting();
    let point = b.data["points"][0]["id"].clone();
    let row = json!({"pointId":point,"includeAnswered":false});
    b.reject(json!({"kind":"postpone","meetingId":m,"create":{"day":"2032-01-02","title":"Next","topicId":b.data["topicIds"][0]},"points":[row,row]}),"invalid_selection");
    b.reject(json!({"kind":"repeat","meetingId":m,"cadence":"weekly","dates":["2032-02-07","2032-02-07"]}),"invalid_date");
    for edit in [
        json!({"kind":"repeat","meetingId":m,"cadence":"weekly","dates":[]}),
        json!({"kind":"repeat","meetingId":m,"cadence":"custom","dates":["2032-02-07"]}),
        json!({"kind":"suggest","meetingId":m,"taskId":point,"templateId":point}),
        json!({"kind":"template","title":"a","category":"\u{0}","guidance":"b"}),
        json!({"kind":"unknown"}),
    ] {
        b.reject(edit, "invalid_request");
    }
    b.reject(
        json!({"kind":"reschedule","meetingId":point,"day":"2032-01-01"}),
        "out_of_scope",
    );
    let before = b.data.clone();
    b.edit(json!({"kind":"reschedule","meetingId":m,"day":"2032-01-31"}));
    assert_eq!(b.data, before);
}
