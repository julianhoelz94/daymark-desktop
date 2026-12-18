//! Check the untrusted renderer boundary without opening a socket or enrolling a profile.
use daymark_core::session::{Choice, Sessions};
use serde_json::json;
use tempfile::tempdir;

/// Configuring a provider requires an explicit action, a trusted binding, consent and HTTPS.
#[test]
fn providers_default_off_and_reject_unsafe_connections() {
    let dir = tempdir().unwrap();
    let mut host = Sessions::default();
    host.set_backup_folder(dir.path().join("settings"));
    let file = dir.path().join("sample.daymark");
    let created = host
        .dispatch("main", json!({"kind":"create"}), Choice::File(&file))
        .unwrap();
    let version = &created["revision"];
    let mut send = |command| {
        host.dispatch(
            "main",
            json!({"kind":"remote","command":command}),
            Choice::None,
        )
    };
    let status = send(json!({"kind":"status"})).unwrap();
    assert!(status["destinations"].as_array().unwrap().is_empty());
    assert_eq!(
        send(json!({"kind":"status","password":"denied"})),
        Err("invalid_request")
    );
    let check = json!({"kind":"webdav","endpoint":"http://example.invalid","username":"","consent":true,"revision":version});
    assert_eq!(send(check), Err("remote_url"));
    assert_eq!(
        send(json!({"kind":"authorize","folder":"Test","consent":false,"revision":version})),
        Err("invalid_request")
    );
    assert_eq!(
        send(json!({"kind":"backup","provider":"dav","revision":-1})),
        Err("stale_revision")
    );
    assert_eq!(
        send(json!({"kind":"backup","provider":"dav","revision":version})),
        Err("remote_missing")
    );
    assert_eq!(
        send(json!({"kind":"download","provider":"drive","version":"../other","revision":version})),
        Ok(serde_json::Value::Null)
    );
}
