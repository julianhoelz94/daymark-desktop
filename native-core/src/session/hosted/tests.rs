//! Pair clean synthetic profiles, restart, sign out, reconcile and revoke.
mod fixture;
use super::*;
use crate::storage::Keys;
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use std::{
    fs,
    time::{Duration, Instant},
};
use tempfile::tempdir;
use url::Url;

/// Emulate the browser's successful redirect. The synthetic grant equals the PKCE challenge.
fn authorize(address: &str) {
    let url = Url::parse(address).unwrap();
    let args = url
        .query_pairs()
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(args["code_challenge_method"], "S256");
    let mut redirect = Url::parse(&args["redirect_uri"]).unwrap();
    assert_eq!(redirect.host_str(), Some("127.0.0.1"));
    redirect
        .query_pairs_mut()
        .extend_pairs([("state", &args["state"]), ("code", &args["code_challenge"])]);
    let agent = ureq::Agent::config_builder()
        .proxy(None)
        .build()
        .new_agent();
    agent.get(redirect.as_str()).call().unwrap();
}

/// Submit a checked native command without privileges to choose a path.
fn request(session: &mut Sessions, command: Value) -> Result<Value> {
    session.dispatch(
        "main",
        json!({"kind":"hosted","command":command}),
        Choice::None,
    )
}

/// Complete a short worker operation, consuming a system browser handoff if needed.
fn run(session: &mut Sessions, command: Value) -> Result<Value> {
    let mut result = request(session, command)?;
    let start = Instant::now();
    while result["busy"] == true {
        assert!(start.elapsed() < Duration::from_secs(30));
        if let Some(url) = result["authorizationUrl"].as_str() {
            authorize(url);
        }
        std::thread::sleep(Duration::from_millis(5));
        result = request(session, json!({"kind":"poll","job":result["job"]}))?;
    }
    Ok(result)
}

/// Reopen the same installation, obtaining keys independently of the account.
fn profile(path: &Path, keys: &Keys) -> Sessions {
    let mut local = Sessions::default();
    let folder = path.parent().unwrap();
    local.set_draft_folder(folder.join("tabs"));
    local.set_backup_folder(folder.join("backup"));
    local
        .dispatch("main", json!({"kind":"open"}), Choice::File(path))
        .unwrap();
    local.owner("main").unwrap().set_keys(keys.clone()).unwrap();
    local
}

/// A deliberate local change in the current repository.
fn edit(session: &mut Sessions, mut command: Value) -> Value {
    let revision = session.read("main").unwrap()["revision"].clone();
    command["expectedRevision"] = revision;
    command["version"] = json!(1);
    command["mutationId"] = json!(Uuid::new_v4().to_string());
    session.command("main", command).unwrap()
}

/// Opt in and confirm both identities.
fn pair(session: &mut Sessions, site: &str) -> Value {
    let revision = session.read("main").unwrap()["revision"].clone();
    let info = run(
        session,
        json!({"kind":"signIn","origin":site,"expectedRevision":revision,"consent":true}),
    )
    .unwrap();
    assert!(info.get("access").is_none());
    run(session,json!({"kind":"pair","repository":info["repository"],"device":info["device"],"expectedRevision":revision})).unwrap()
}

/// Pull, publish, and read the complete transfer back before receiving acknowledgement.
fn sync(session: &mut Sessions) -> Result<()> {
    for _ in 0..15 {
        let result = run(session, json!({"kind":"sync"}))?;
        if result["synced"] == true {
            return Ok(());
        }
        assert_eq!(result["more"], true);
    }
    Err(BAD)
}

/// Seed matching offline files with one common action.
fn shared(dir: &Path) -> (std::path::PathBuf, std::path::PathBuf, Keys) {
    let keys = Keys::provision(&dir.join("normal"), &dir.join("spare"), None).unwrap();
    let a = dir.join("first/copy.daymark");
    let b = dir.join("second/copy.daymark");
    fs::create_dir_all(a.parent().unwrap()).unwrap();
    fs::create_dir_all(b.parent().unwrap()).unwrap();
    drop(Owner::create(&a).unwrap());
    let mut first = profile(&a, &keys);
    edit(&mut first, json!({"kind":"topic","title":"Shared"}));
    drop(first);
    fs::copy(&a, &b).unwrap();
    (a, b, keys)
}

/// Independent approval required before another device can read or write.
fn approve(first: &mut Sessions, second: &mut Sessions, site: &str) {
    assert_eq!(pair(first, site)["active"], true);
    assert_eq!(pair(second, site)["pending"], true);
    let devices = run(first, json!({"kind":"devices"})).unwrap();
    assert_eq!(devices["devices"].as_array().unwrap().len(), 2);
    let target = second.device.as_ref().unwrap();
    run(first, json!({"kind":"approve","target":target})).unwrap();
    assert_eq!(pair(second, site)["active"], true);
}

/// Equal attachments in different changes round-trip as one physical local blob.
fn resource(first: &mut Sessions) {
    let topic = first.read("main").unwrap()["topicIds"][0].clone();
    let item = json!({"kind":"file","title":"Cover","filename":"Cover.bin","mime":"application/octet-stream","payload":STANDARD.encode([34u8;1024])});
    edit(
        first,
        json!({"kind":"workflow","feature":"resources","edit":{"kind":"add","topicId":topic,"items":[item]}}),
    );
}

/// Include durable local writes, encryption, server acknowledgement and the second owner's read.
/// A routine smoke test uses one sample. The opt-in rehearsal reports a nearest-rank warm p95.
fn warm_edits(first: &mut Sessions, second: &mut Sessions) -> usize {
    let count = if std::env::var("DAYMARK_HOSTED_MEASURE").as_deref() == Ok("1") {
        20
    } else {
        1
    };
    let mut elapsed = Vec::new();
    for index in 0..count {
        let title = format!("Generated change {index}");
        let start = Instant::now();
        edit(first, json!({"kind":"topic","title":title}));
        sync(first).unwrap();
        sync(second).unwrap();
        let state = second.read("main").unwrap();
        let topics = state["topics"].as_array().unwrap();
        assert_eq!(topics.len(), 3 + index);
        assert!(topics.iter().any(|topic| topic["title"] == title));
        elapsed.push(start.elapsed().as_millis());
    }
    elapsed.sort_unstable();
    println!(
        "Warm native edits {count}, p95 {} ms",
        elapsed[(count * 95).div_ceil(100) - 1]
    );
    count
}

#[test]
fn two_personal_profiles_reconcile() {
    let dir = tempdir().unwrap();
    let relay = fixture::LocalServer::start();
    let (a, b, keys) = shared(dir.path());
    let mut first = profile(&a, &keys);
    let mut second = profile(&b, &keys);
    approve(&mut first, &mut second, &relay.site);
    sync(&mut first).unwrap();
    sync(&mut second).unwrap();
    resource(&mut first);
    edit(&mut second, json!({"kind":"topic","title":"Other"}));
    sync(&mut first).unwrap();
    drop(second);
    let mut second = profile(&b, &keys);
    sync(&mut second).unwrap();
    sync(&mut first).unwrap();
    resource(&mut first);
    sync(&mut first).unwrap();
    sync(&mut second).unwrap();
    for session in [&mut first, &mut second] {
        let seen = session.read("main").unwrap();
        assert_eq!(seen["topics"].as_array().unwrap().len(), 2);
        let records = seen["workflows"]["resources"]["items"].as_array().unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0]["hash"], records[1]["hash"]);
    }
    let delivered = warm_edits(&mut first, &mut second);
    edit(&mut first, json!({"kind":"topic","title":"Queued"}));
    run(&mut first, json!({"kind":"disconnect"})).unwrap();
    assert_eq!(sync(&mut first), Err(LOGIN));
    assert_eq!(pair(&mut first, &relay.site)["active"], true);
    sync(&mut first).unwrap();
    run(&mut first, json!({"kind":"revoke","target":second.device})).unwrap();
    assert_eq!(sync(&mut second), Err("hosted_denied"));
    assert_eq!(
        second.read("main").unwrap()["topics"]
            .as_array()
            .unwrap()
            .len(),
        2 + delivered
    );
}

#[test]
fn never_follow_unsafe_configuration_or_an_unreviewed_operation() {
    for site in [
        "http://www.example.org",
        "https://me:password@docs.example",
        "https://host.example/path",
        "https://x.example?data",
        "file:///tmp",
    ] {
        assert!(net::origin(site).is_err());
    }
    let dir = tempdir().unwrap();
    let (a, _, keys) = shared(dir.path());
    let mut first = profile(&a, &keys);
    let state = request(&mut first, json!({"kind":"status"})).unwrap();
    assert_eq!(state["active"], false);
    assert_eq!(
        request(&mut first, json!({"kind":"poll","job":"missing"})),
        Err("hosted_cancelled")
    );
    assert_eq!(
        request(&mut first, json!({"kind":"status","path":"bad"})),
        Err("invalid_request")
    );
    let site = "https://docs.example";
    assert_eq!(
        request(
            &mut first,
            json!({"kind":"signIn","origin":site,"expectedRevision":0,"consent":true})
        ),
        Err("stale_revision")
    );
    assert_eq!(
        request(
            &mut first,
            json!({"kind":"signIn","origin":site,"expectedRevision":1,"consent":false})
        ),
        Err("invalid_request")
    );
    assert_eq!(
        request(&mut first, json!({"kind":"cancel","job":"missing"})),
        Err("hosted_cancelled")
    );
}

#[test]
fn an_outage_never_drops_unacknowledged_work_or_moves_the_cursor() {
    let relay = fixture::LocalServer::start();
    let dir = tempdir().unwrap();
    let (a, _, keys) = shared(dir.path());
    let mut local = profile(&a, &keys);
    pair(&mut local, &relay.site);
    sync(&mut local).unwrap();
    sync(&mut local).unwrap();
    let root = local.schedule_root.clone().unwrap();
    let device = local.device.clone().unwrap();
    let scope = Scope::new(local.owner("main").unwrap(), device, &root);
    let initial = Book::read(&scope, &relay.site, &keys).unwrap();
    edit(&mut local, json!({"kind":"topic","title":"Offline"}));
    for (status, code) in [
        (503, OFFLINE),
        (401, LOGIN),
        (409, "sync_identity"),
        (422, BAD),
    ] {
        relay
            .fail
            .store(status, std::sync::atomic::Ordering::Release);
        assert_eq!(sync(&mut local), Err(code));
        let report = reconcile::status(local.owner("main").unwrap(), &root).unwrap();
        assert_eq!(report["upload"], 1);
        assert_eq!(report["error"], code);
        assert_eq!(
            Book::read(&scope, &relay.site, &keys).unwrap().cursor,
            initial.cursor
        );
    }
    // Model a complete app restart: the access token dies while the vault proof survives.
    scope.forget().unwrap();
    drop(local);
    relay.fail.store(0, std::sync::atomic::Ordering::Release);
    let mut next = profile(&a, &keys);
    assert_eq!(sync(&mut next), Err(LOGIN));
    let state = request(&mut next, json!({"kind":"status"})).unwrap();
    assert!(state["origin"].is_null());
    assert_eq!(state["active"], true);
    let revision = next.read("main").unwrap()["revision"].clone();
    run(
        &mut next,
        json!({"kind":"signIn","origin":relay.site,"expectedRevision":revision,"consent":true}),
    )
    .unwrap();
    sync(&mut next).unwrap();
    assert_eq!(
        Book::read(&scope, &relay.site, &keys).unwrap().cursor,
        initial.cursor + 1
    );
    let pending = request(&mut next, json!({"kind":"sync"})).unwrap();
    assert_eq!(pending["busy"], true);
    assert_eq!(
        request(&mut next, json!({"kind":"devices"})),
        Err("hosted_busy")
    );
    assert_eq!(
        request(&mut next, json!({"kind":"cancel","job":"stale"})),
        Err("hosted_cancelled")
    );
    request(&mut next, json!({"kind":"cancel","job":pending["job"]})).unwrap();
    assert_eq!(
        request(&mut next, json!({"kind":"poll","job":pending["job"]})),
        Err("hosted_cancelled")
    );
}

#[test]
fn malformed_ciphertext_and_substituted_receipts_never_advance_the_cursor() {
    let dir = tempdir().unwrap();
    let relay = fixture::LocalServer::start();
    let (a, _, keys) = shared(dir.path());
    let owner = Owner::open(&a).unwrap();
    let scope = Scope::new(&owner, Uuid::new_v4().to_string(), dir.path());
    let mut remote = channel::Channel {
        keys,
        scope,
        account: profile::Account {
            site: relay.site.clone(),
            proof: zeroize::Zeroizing::new(secret()),
            access: zeroize::Zeroizing::new("synthetic".into()),
        },
        net: net::Net::new(Default::default()),
        book: Book::default(),
    };
    let answer = remote.call(json!({"kind":"pair"})).unwrap();
    remote.book.epoch = Some(Uuid::new_v4().to_string());
    assert_eq!(remote.call(json!({"kind":"pull"})), Err("sync_identity"));
    remote.book.epoch = Some(answer["epoch"].as_str().unwrap().to_owned());
    assert_eq!(remote.read(&[], 1), Err(BAD));
    assert_eq!(remote.read(&["short".into()], 1), Err(BAD));
    let address = hash(b"payload");
    remote
        .call(json!({"kind":"put","hash":address,"bytes":STANDARD.encode(b"wrong")}))
        .unwrap();
    assert_eq!(remote.read(&[address], 1), Err(BAD));
    let original = Uuid::new_v4().to_string();
    let bytes =
        serde_json::to_vec(&json!({"changes":[{"id":original,"rows":[]}],"blobs":{}})).unwrap();
    let chunks = remote.send(&bytes).unwrap();
    remote.call(json!({"kind":"publish","ids":[Uuid::new_v4().to_string()],"chunks":chunks,"resources":[]})).unwrap();
    assert!(matches!(remote.exchange(None), Err(BAD)));
    assert_eq!(remote.book.cursor, 0);
    assert!(remote.book.delivered.is_empty());
    remote
        .net
        .stop
        .store(true, std::sync::atomic::Ordering::Release);
    assert_eq!(remote.net.check(), Err("hosted_cancelled"));
}

/// Crash between a committed download and the next acknowledgement. Restore an older
/// file at the same path and check both the offline display and the worker's own cursor.
#[test]
fn restored_file_missing_an_interrupted_download_cannot_appear_synced() {
    let dir = tempdir().unwrap();
    let relay = fixture::LocalServer::start();
    let (a, b, keys) = shared(dir.path());
    let mut sender = profile(&a, &keys);
    let mut receiver = profile(&b, &keys);
    approve(&mut sender, &mut receiver, &relay.site);
    sync(&mut sender).unwrap();
    sync(&mut receiver).unwrap();
    let root = receiver.schedule_root.clone().unwrap();
    let profile_path = fs::read_dir(root.join("connections"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let old_profile = fs::read(&profile_path).unwrap();
    drop(receiver);
    let old_file = fs::read(&b).unwrap();
    let mut receiver = profile(&b, &keys);
    edit(&mut sender, json!({"kind":"topic","title":"Remote"}));
    sync(&mut sender).unwrap();
    let round = run(&mut receiver, json!({"kind":"sync"})).unwrap();
    assert_eq!(round["received"], 1);
    assert_eq!(round["more"], true);
    drop(receiver);

    fs::write(&b, old_file).unwrap();
    let mut restored = profile(&b, &keys);
    let report = reconcile::status(restored.owner("main").unwrap(), &root).unwrap();
    assert_eq!(report["error"], "sync_missing_base");
    assert_eq!(sync(&mut restored), Err("sync_missing_base"));
    // An older device catalog lacks the extra receipt. The encrypted cursor still
    // must not be used, even when the ordinary upload queue looks empty.
    fs::write(profile_path, old_profile).unwrap();
    assert_eq!(sync(&mut restored), Err("sync_missing_base"));
    let report = reconcile::status(restored.owner("main").unwrap(), &root).unwrap();
    assert_eq!(report["error"], "sync_missing_base");
    assert_eq!(
        restored.read("main").unwrap()["topics"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
