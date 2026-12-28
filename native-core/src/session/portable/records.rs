//! Scope by stable ID before serialization. Root content and device metadata never mix.
use super::{BAD, Scope};
use crate::{DbResult, Result, meetings};
use rusqlite::Transaction;
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// Shared read-only array access for optional projections.
pub(super) fn items(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

/// Optional strings, including undated meetings, display as empty cells.
pub(super) fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// Collect the requested rows without changing their order.
fn select(rows: &Value, keep: impl Fn(&Value) -> bool) -> Value {
    Value::Array(items(rows).iter().filter(|r| keep(r)).cloned().collect())
}

/// All selected identities are looked up in sets, never matched by title.
type Ids = BTreeSet<String>;

/// Retain canonical, nonempty identities.
fn ids(rows: &Value, key: &str) -> Ids {
    items(rows)
        .iter()
        .filter_map(|r| r[key].as_str().map(String::from))
        .collect()
}

/// Project children by their stable owner identity.
fn related(rows: &Value, key: &str, owners: &Ids) -> Value {
    select(rows, |r| owners.contains(text(&r[key])))
}
impl Scope {
    /// A named topic always includes archived records if present in the current projection.
    fn includes(&self, kind: &str, r: &Value) -> bool {
        match self.kind.as_str() {
            "all" => true,
            "topic" => r["topicId"] == self.id,
            k => k == kind && r["id"] == self.id,
        }
    }

    /// Reject mismatched selectors, deleted targets and stale editors.
    fn check(&self, state: &Value) -> Result<()> {
        if state["repositoryId"] != self.repository_id || state["revision"] != self.revision {
            return Err("stale_revision");
        }
        let records = match self.kind.as_str() {
            "all" if self.id.is_empty() => return Ok(()),
            "topic" => &state["topics"],
            "meeting" => &state["meetings"],
            "task" => &state["tasks"],
            "resource" => &state["workflows"]["resources"]["items"],
            _ => return Err(BAD),
        };
        items(records)
            .iter()
            .any(|r| r["id"] == self.id)
            .then_some(())
            .ok_or("out_of_scope")
    }
}

/// Keep each cross-scope reference as an ID, without expanding into unrelated records.
fn references(state: &Value, scope: &Scope, data: &mut Value, meetings: &Ids, tasks: &Ids) {
    let flows = &state["workflows"];
    let library = &flows["resources"];
    let links = select(&library["links"], |r| {
        meetings.contains(text(&r["id"]))
            || tasks.contains(text(&r["id"]))
            || scope.kind == "resource" && r["resourceId"] == scope.id
    });
    let attachments = ids(&links, "resourceId");
    data["resources"] = select(&library["items"], |r| {
        scope.includes("resource", r) || attachments.contains(text(&r["id"]))
    });
    data["attachments"] = links;
    data["links"] = select(&state["links"], |r| {
        meetings.contains(text(&r["meetingId"])) || tasks.contains(text(&r["taskId"]))
    });
    data["edges"] = related(&flows["taskflow"]["edges"], "taskId", tasks);
    data["series"] = related(&flows["taskflow"]["series"], "taskId", tasks);
    let mut external = Ids::new();
    for (field, keys) in [
        ("links", &["taskId", "meetingId"][..]),
        ("edges", &["parentId", "followsId"]),
        ("attachments", &["id"]),
        ("origins", &["sourceId", "rootId"]),
    ] {
        for key in keys {
            external.extend(ids(&data[field], key));
        }
    }
    let points = ids(&data["points"], "id");
    external.retain(|id| !tasks.contains(id) && !meetings.contains(id) && !points.contains(id));
    data["external"] = json!(external);
}

/// Reported dates are immutable strings. Sessions retain timestamps without a device identifier.
fn time(db: &Transaction<'_>, state: &Value, data: &mut Value, all: bool) -> Result<()> {
    let sessions:String=db.query_row("SELECT json_group_array(json_object('id',id,'occurrenceId',occurrence_id,'started',started,'stopped',stopped) ORDER BY id) FROM focus_session",[],|row|row.get(0)).db()?;
    let ids = ids(&data["occurrences"], "id");
    data["focus"] = related(
        &serde_json::from_str(&sessions).map_err(|_| BAD)?,
        "occurrenceId",
        &ids,
    );
    data["hours"] = if all {
        state["workflows"]["timebook"]["hours"].clone()
    } else {
        json!({})
    };
    Ok(())
}

/// Never serialize the whole workspace, revision log, delivery state or private local configuration.
pub(super) fn collect(db: &Transaction<'_>, scope: &Scope) -> Result<Value> {
    let state = meetings::snapshot(db)?;
    scope.check(&state)?;
    let flows = &state["workflows"];
    let book = &flows["sessionbook"];
    let all = scope.kind == "all";
    let mut data = json!({"scope":scope,"revision":scope.revision,
        "omitted":["Deleted and skipped records, history, drafts, credentials and device settings","Inline references remain literal and may point outside this copy"]});
    data["meetings"] = select(&state["meetings"], |r| scope.includes("meeting", r));
    data["tasks"] = select(&state["tasks"], |r| scope.includes("task", r));
    let meetings = ids(&data["meetings"], "id");
    let tasks = ids(&data["tasks"], "id");
    data["occurrences"] = related(&state["occurrences"], "taskId", &tasks);
    data["points"] = related(&state["points"], "meetingId", &meetings);
    let points = ids(&data["points"], "id");
    data["replies"] = related(&state["replies"], "pointId", &points);
    data["origins"] = related(&book["origins"], "pointId", &points);
    data["citations"] = related(&book["citations"], "pointId", &points);
    data["meetingSeries"] = related(&book["series"], "meetingId", &meetings);
    references(&state, scope, &mut data, &meetings, &tasks);
    let mut topics = ids(&data["meetings"], "topicId");
    topics.extend(ids(&data["tasks"], "topicId"));
    topics.extend(ids(&data["resources"], "topicId"));
    data["topics"] = select(&state["topics"], |r| {
        all || topics.contains(text(&r["id"])) || scope.kind == "topic" && r["id"] == scope.id
    });
    if all {
        data["templates"] = book["templates"].clone();
        data["goals"] = flows["views"]["goals"].clone();
        data["estimates"] = flows["views"]["estimates"].clone();
        data["inbox"] = flows["inbox"]["items"].clone();
    } else {
        data["omitted"].as_array_mut().unwrap().push(json!("Other records, unlinked resources outside scope, daily totals, templates, goals, estimates and Inbox"));
    }
    time(db, &state, &mut data, all)?;
    Ok(data)
}
