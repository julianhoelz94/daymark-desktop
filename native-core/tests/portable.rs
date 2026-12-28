//! Independent native requests and raw export reads on synthetic data.
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use std::{fs, path::Path};
use tempfile::tempdir;
use uuid::Uuid;

/// Real window dispatch with a simulated trusted picker.
fn call(host: &mut Sessions, kind: &str, command: Value, choice: Choice<'_>) -> Result<Value> {
    host.dispatch("a", json!({"kind":kind,"command":command}), choice)
}

/// Create durable synthetic linked work and one explicitly reported zero.
fn seed(host: &mut Sessions, folder: &Path) -> Value {
    host.set_draft_folder(folder.join("prefs"));
    host.dispatch(
        "a",
        json!({"kind":"create"}),
        Choice::File(&folder.join("a.daymark")),
    )
    .unwrap();
    let mut state = json!({"revision":0});
    for mut input in [
        json!({"kind":"topic","title":Uuid::new_v4().to_string()}),
        json!({"kind":"capture","meeting":"冬 / ?","point":{"text":"A","reply":"B"},"action":{"title":"=SUM(1,2)\nline","planned":["2026-01-02","2026-01-03"],"due":"2026-01-04"}}),
        json!({"kind":"workflow","feature":"timebook","edit":{"kind":"report","day":"2026-01-02","minutes":0}}),
        json!({"kind":"workflow","feature":"resources","edit":{"kind":"add","items":[{"kind":"snippet","title":"Sample","mime":"text/plain","payload":"SGk="}]}}),
    ] {
        if input["kind"] == "capture" {
            input["topicId"] = state["topicIds"][0].clone();
        }
        if input["feature"] == "resources" {
            input["edit"]["topicId"] = state["topicIds"][0].clone();
            input["edit"]["target"] = json!({"kind":"meeting","id":state["meetings"][0]["id"]});
        }
        input["expectedRevision"] = state["revision"].clone();
        input["mutationId"] = json!(Uuid::new_v4().to_string());
        input["version"] = json!(1);
        state = call(host, "execute", input, Choice::None).unwrap();
    }
    state
}

/// Only a successful plan supplies a token for the selected destination.
fn plan(s: &Value, kind: &str, id: &Value) -> Value {
    json!({"kind":"plan","scope":{"repositoryId":s["repositoryId"],"revision":s["revision"],"kind":kind,"id":id}})
}

/// Check an export without invoking the projection code.
fn publish(h: &mut Sessions, request: Value, folder: &Path) -> Value {
    let p = call(h, "portable", request, Choice::File(folder)).unwrap();
    let write = json!({"kind":"write","token":p["token"]});
    let r = call(h, "portable", write.clone(), Choice::Confirmed).unwrap();
    assert_eq!(
        call(h, "portable", write, Choice::Confirmed),
        Err("preview_required")
    );
    let target = folder.join(r["name"].as_str().unwrap());
    assert!(target.join("manifest.json").is_file());
    let data: Value =
        serde_json::from_slice(&fs::read(target.join("records.json")).unwrap()).unwrap();
    if data["scope"]["kind"] == "all" {
        assert!(
            fs::read_to_string(target.join("tasks.csv"))
                .unwrap()
                .contains("'=SUM")
        );
        assert!(
            fs::read_to_string(target.join("hours.csv"))
                .unwrap()
                .contains("0:00")
        );
        assert_eq!(
            fs::read(target.join(data["resources"][0]["path"].as_str().unwrap())).unwrap(),
            b"Hi"
        );
        assert!(data.get("workflows").is_none());
    }
    data
}

#[test]
fn export_scope_and_external_links() {
    let d = tempdir().unwrap();
    let f = d.path();
    let mut h = Sessions::default();
    let s = seed(&mut h, f);
    let all = plan(&s, "all", &json!(""));
    let preview = call(&mut h, "portable", all.clone(), Choice::File(f)).unwrap();
    assert!(
        call(&mut h, "portable", json!({"kind":"cancel"}), Choice::None)
            .unwrap()
            .is_null()
    );
    assert_eq!(
        call(
            &mut h,
            "portable",
            json!({"kind":"write","token":preview["token"]}),
            Choice::Confirmed
        ),
        Err("preview_required")
    );
    let data = publish(&mut h, all.clone(), f);
    assert_eq!(data["occurrences"], s["occurrences"]);
    assert_eq!(data["hours"]["2026-01-02"], 0);
    for (kind, id) in [
        ("meeting", &s["meetings"][0]["id"]),
        ("task", &s["tasks"][0]["id"]),
        ("topic", &s["topicIds"][0]),
        ("resource", &data["resources"][0]["id"]),
    ] {
        let part = publish(&mut h, plan(&s, kind, id), f);
        assert_eq!(part["hours"], json!({}));
        if kind == "meeting" {
            assert_eq!(part["tasks"], json!([]));
            assert_eq!(part["external"], json!([s["tasks"][0]["id"]]));
            assert_eq!(part["resources"].as_array().unwrap().len(), 1);
        }
    }
    let mut stale = all.clone();
    stale["scope"]["revision"] = json!(0);
    assert_eq!(
        call(&mut h, "portable", stale, Choice::File(f)),
        Err("stale_revision")
    );
    assert_eq!(
        call(
            &mut h,
            "portable",
            plan(&s, "task", &json!("../x")),
            Choice::File(f)
        ),
        Err("out_of_scope")
    );
    assert_eq!(
        call(
            &mut h,
            "portable",
            plan(&s, "bogus", &json!("")),
            Choice::File(f)
        ),
        Err("invalid_request")
    );
    assert_eq!(
        call(&mut h, "portable", all, Choice::File(&f.join("a.daymark"))),
        Err("unsafe_path")
    );
}

#[test]
fn private_preferences_and_grouped_activity() {
    let d = tempdir().unwrap();
    let mut h = Sessions::default();
    let s = seed(&mut h, d.path());
    for kind in ["report", "activity"] {
        let summary=call(&mut h,"execute",json!({"kind":"timelineReview","version":1,"expectedRevision":s["revision"],"query":{"kind":kind}}),Choice::None).unwrap();
        if kind == "activity" {
            let rows = summary["events"].as_array().unwrap();
            assert_eq!(rows.len(), 4);
            assert!(
                rows[2]["ids"]
                    .as_array()
                    .unwrap()
                    .contains(&s["tasks"][0]["id"])
            );
        } else {
            assert_eq!(summary["focus"], json!([]));
        }
    }
    let mut preferences = json!({"kind":"tabs","edit":{"kind":"reports"}});
    let original = h.dispatch("a", preferences.clone(), Choice::None).unwrap();
    let mut change = preferences.clone();
    change["edit"]["change"] = original;
    change["edit"]["change"]["items"] = json!([{"name":"Due","kind":"overdue","topic":"","start":"","end":"","group":"","sort":"","until":"","columns":"","density":"","theme":""}]);
    let saved = h.dispatch("a", change.clone(), Choice::None).unwrap();
    assert_eq!(h.dispatch("a", change, Choice::None), Err("stale_revision"));
    assert_eq!(
        h.dispatch("a", preferences.clone(), Choice::None).unwrap(),
        saved
    );
    preferences["edit"]["change"] = json!({"version":1,"items":[{}]});
    assert_eq!(
        h.dispatch("a", preferences, Choice::None),
        Err("invalid_request")
    );
}

#[test]
fn diagnostics_accept_only_previewed_measurements() {
    let d = tempdir().unwrap();
    let mut h = Sessions::default();
    let s = seed(&mut h, d.path());
    let mut request = json!({"kind":"performance","revision":s["revision"],"metrics":{"typingP95Ms":32,"searchP95Ms":1,"saveP95Ms":5,"startupMs":50,"heapBytes":null}});
    let marker = Uuid::new_v4().to_string();
    request["metrics"]["secret"] = json!(marker);
    assert_eq!(
        call(&mut h, "health", request.clone(), Choice::None),
        Err("invalid_request")
    );
    request["metrics"].as_object_mut().unwrap().remove("secret");
    let review = call(&mut h, "health", request, Choice::None).unwrap();
    assert!(
        review["tables"]
            .as_array()
            .unwrap()
            .contains(&json!("task"))
    );
    let out = d.path().join("summary.json");
    call(
        &mut h,
        "health",
        json!({"kind":"export","token":review["token"]}),
        Choice::File(&out),
    )
    .unwrap();
    let bytes = fs::read_to_string(out).unwrap();
    assert!(!bytes.contains(&marker) && !bytes.contains(s["repositoryId"].as_str().unwrap()));
    assert_eq!(
        serde_json::from_str::<Value>(&bytes).unwrap(),
        review["diagnostic"]
    );
}
