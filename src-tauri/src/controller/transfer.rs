//! Only trusted host decisions may supply filesystem paths or launch sign-in.
use super::{Result, Value, dialogs};

/// Select an action-specific native prompt. Secret material never crosses the bridge.
pub(super) fn prompt<'a>(service: &'a str, command: &Value, secure: bool) -> &'a str {
    let action = command["kind"].as_str().unwrap_or_default();
    match (service, action) {
        ("health", "inspectFile") | ("protection", "open") => "open",
        ("health", "snapshot") => "preview",
        ("health", "export") => "diagnostic",
        ("portable", "plan") | ("migrate", "inspect") => "folder",
        ("health", "recover")
        | ("migrate", "import" | "reconcile")
        | ("protection", "create" | "convert")
        | ("remote", "download") => "copy",
        ("protection", "key") => "writeKey",
        ("protection", "recovery") => "writeRecovery",
        ("protection", "unlock" | "passphrase") => "readKey",
        ("remote", "webdav") if command["username"].as_str().is_some_and(|s| !s.is_empty()) => {
            "davPassword"
        }
        ("backup", _) if secure => "copy",
        _ => service,
    }
}

/// A failed system launch must not leave the private loopback listener waiting for consent.
pub(super) fn launch(window: &super::WebviewWindow, result: Value) -> Result<Value> {
    use tauri::Manager;
    let pending = result
        .get("authorizationUrl")
        .and_then(Value::as_str)
        .map(str::to_owned);
    authorization(result).inspect_err(|_| {
        if let Some(url) = pending
            && let Ok(host) = super::sessions(window.app_handle())
        {
            host.browser_unavailable(window.label(), &url);
        }
    })
}

/// Pass only host-generated, secure provider URLs to the system browser and redact the result.
pub(super) fn authorization(mut result: Value) -> Result<Value> {
    if let Some(value) = result
        .as_object_mut()
        .and_then(|o| o.remove("authorizationUrl"))
    {
        let url = value.as_str().ok_or("invalid_request")?;
        let parsed = tauri::Url::parse(url).map_err(|_| "invalid_request")?;
        if parsed.scheme() != "https"
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || !parsed.has_host()
        {
            return Err("invalid_request");
        }
        dialogs::open_link(parsed.as_str())?;
    }
    Ok(result)
}

/// Check dialog routing without accessing a user's files or launching a browser.
#[test]
fn transfer_authority() {
    use serde_json::json;
    assert_eq!(prompt("backup", &Value::Null, true), "copy");
    assert_eq!(prompt("backup", &Value::Null, false), "backup");
    assert_eq!(
        prompt("migrate", &json!({"kind":"inspect"}), false),
        "folder"
    );
    assert_eq!(
        prompt("protection", &json!({"kind":"recovery"}), false),
        "writeRecovery"
    );
    assert!(authorization(json!({"authorizationUrl":"file:///sensitive"})).is_err());
    assert!(authorization(json!({"authorizationUrl":"https://user@example.invalid"})).is_err());
    assert_eq!(
        authorization(json!({"done":true})),
        Ok(json!({"done":true}))
    );
}
