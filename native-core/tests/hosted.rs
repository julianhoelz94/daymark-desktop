//! Exercise public host permissions without looking up an account or making a network request.
use daymark_core::{
    Result,
    session::{Choice, Sessions},
};
use serde_json::{Value, json};
use tempfile::tempdir;

/// Submit an untrusted renderer operation to its current window only.
fn request(sessions: &mut Sessions, command: Value) -> Result<Value> {
    sessions.dispatch(
        "private",
        json!({"kind":"hosted","command":command}),
        Choice::None,
    )
}

#[test]
fn no_hosted_network_command_before_a_writable_owner_and_explicit_protection() {
    let root = tempdir().unwrap();
    let mut sessions = Sessions::default();
    sessions.set_draft_folder(root.path().join("drafts"));
    sessions.set_backup_folder(root.path().join("backup"));
    assert_eq!(
        request(&mut sessions, json!({"kind":"status"})),
        Err("no_repository")
    );
    sessions
        .dispatch(
            "private",
            json!({"kind":"create"}),
            Choice::File(&root.path().join("local.daymark")),
        )
        .unwrap();
    let local = sessions
        .dispatch("private", json!({"kind":"current"}), Choice::None)
        .unwrap();
    let sign_in = json!({"kind":"signIn","origin":"https://synthetic.invalid","consent":true,"expectedRevision":local["revision"]});
    assert_eq!(request(&mut sessions, sign_in), Err("protection_required"));
    for command in [
        json!({"kind":"publish","ids":[]}),
        json!({"kind":"poll","access":"untrusted"}),
        json!({"kind":"status","device":"untrusted"}),
        json!({"kind":"signIn","origin":"https://synthetic.invalid","expectedRevision":local["revision"]}),
    ] {
        assert_eq!(request(&mut sessions, command), Err("invalid_request"));
    }
    assert_eq!(
        sessions
            .dispatch("private", json!({"kind":"current"}), Choice::None)
            .unwrap()["revision"],
        local["revision"]
    );
}
