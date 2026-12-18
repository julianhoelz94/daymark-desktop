//! Cancel detached network work without ever blocking local edits or transferring a storage owner.
use super::{
    BAD, Book, Local, OFFLINE, PROVIDER, Request, Scope, channel::Channel, delivery::Round,
    net::Net, oauth, reconcile,
};
use crate::{
    Result,
    storage::{Keys, valid_id},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender, TryRecvError},
    },
};

/// Work handed to an isolated, cancellable worker.
pub(super) enum Work {
    /// Selected HTTPS site.
    Login(String),
    /// Request or recheck pairing.
    Pair,
    /// Fetch, approve or revoke.
    Devices(Value),
    /// Reviewed outgoing journal and local action identities, even on an idle poll.
    Sync(Option<Vec<u8>>, BTreeSet<String>),
}

/// Only the owning window may finalize these private worker results.
enum Event {
    /// Launch system browser through the trusted native host.
    Launch(String),
    /// Short-lived access token, held in memory only.
    Login(String, zeroize::Zeroizing<String>),
    /// Explicit pairing result, including a possible pending approval.
    Pair(String, Book, bool),
    /// Redacted installation list.
    Devices(Value),
    /// Next durable transaction or confirmation.
    Round(String, Book, Round),
}

/// Keep sensitive provider errors and token fields away from the renderer.
fn devices(reply: Value) -> Result<Value> {
    let mut output = vec![];
    for row in reply["devices"].as_array().ok_or(BAD)? {
        let id = row["device"].as_str().filter(|v| valid_id(v)).ok_or(BAD)?;
        let state = row["state"]
            .as_str()
            .filter(|s| matches!(*s, "active" | "pending" | "revoked"))
            .ok_or(BAD)?;
        let seen = row["seen"]
            .as_str()
            .filter(|s| {
                s.len() <= 32
                    && s.bytes()
                        .all(|b| b.is_ascii_digit() || b"-T:Z.".contains(&b))
            })
            .ok_or(BAD)?;
        output.push(json!({"device":id,"state":state,"seen":seen}));
    }
    Ok(json!({"devices":output}))
}

/// All network requests and all work encrypting or downloading content happen on this thread.
fn perform(
    work: Work,
    net: Net,
    scope: Scope,
    keys: Keys,
    send: &Sender<Result<Event>>,
) -> Result<Event> {
    if let Work::Login(site) = work {
        let token = oauth::login(&net, &site, |url| {
            send.send(Ok(Event::Launch(url))).map_err(|_| OFFLINE)
        })?;
        return Ok(Event::Login(site, token));
    }
    let account = scope.account()?;
    let site = account.site.clone();
    let book = Book::read(&scope, &site, &keys)?;
    let mut remote = Channel {
        scope,
        keys,
        account,
        book,
        net,
    };
    match work {
        Work::Pair => {
            let answer = remote.call(json!({"kind":"pair"}))?;
            remote.book.epoch = Some(answer["epoch"].as_str().ok_or(BAD)?.to_owned());
            Ok(Event::Pair(site, remote.book, answer["state"] == "active"))
        }
        Work::Devices(body) => Ok(Event::Devices(devices(remote.call(body)?)?)),
        Work::Sync(raw, known) => {
            if !remote.book.delivered.is_subset(&known) {
                return Err("sync_missing_base");
            }
            if remote.book.epoch.is_none() {
                return Err("sync_identity");
            }
            let progress = remote.exchange(raw)?;
            Ok(Event::Round(site, remote.book, progress))
        }
        Work::Login(_) => Err(BAD),
    }
}

/// Keep each job pinned to its original owner.
struct Task {
    /// A delayed window poll can never claim a replacement task.
    job: String,
    /// Connection scope at the time of approval.
    scope: Scope,
    /// Cancellable even while the remote server is unavailable.
    stop: Arc<AtomicBool>,
    /// Native replies, never serialized wholesale.
    events: Receiver<Result<Event>>,
    /// Only transfer failures update connected queue status.
    sync: bool,
}

impl Drop for Task {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

/// No implicit global credentials. Every operation belongs to one open file and one window.
#[derive(Default)]
pub(in crate::session) struct Hosted(HashMap<String, Task>);

impl Hosted {
    /// Drop the result channel and cancel outstanding requests.
    pub(in crate::session) fn close(&mut self, label: &str) {
        self.0.remove(label);
    }

    /// Route local controls synchronously, then spawn only authenticated network work.
    pub(super) fn handle(&mut self, mut local: Local<'_>, request: Request) -> Result<Value> {
        match request {
            Request::Status {} => return local.describe(),
            Request::Cancel { job } => {
                self.current(&local, &job)?;
                self.close(local.label);
                return Ok(json!({}));
            }
            Request::Poll { job } => return self.poll(&mut local, &job),
            Request::Disconnect {} => {
                self.0.retain(|_, task| task.scope != local.scope);
                return local.disconnect();
            }
            _ => {}
        }
        if self.0.values().any(|task| task.scope == local.scope) {
            return Err("hosted_busy");
        }
        let work = local.prepare(request)?;
        let keys = local.owner.keys()?.clone();
        let (send, events) = mpsc::channel();
        let scope = local.scope.clone();
        let net = Net::new(Arc::default());
        let job = uuid::Uuid::new_v4().to_string();
        let task = Task {
            job: job.clone(),
            scope: local.scope,
            events,
            stop: net.stop.clone(),
            sync: matches!(work, Work::Sync(..)),
        };
        std::thread::Builder::new()
            .spawn(move || {
                let reply = perform(work, net, scope, keys, &send);
                let _ = send.send(reply);
            })
            .map_err(|_| OFFLINE)?;
        self.0.insert(local.label.to_owned(), task);
        Ok(json!({"busy":true,"job":job}))
    }

    /// Check the current binding before accepting any asynchronous result.
    fn current(&self, local: &Local<'_>, job: &str) -> Result<&Task> {
        let task = self.0.get(local.label).ok_or("hosted_cancelled")?;
        if task.scope != local.scope {
            return Err("sync_identity");
        }
        if task.job != job {
            return Err("hosted_cancelled");
        }
        Ok(task)
    }

    /// Finalize one event only for the live window and job.
    fn poll(&mut self, local: &mut Local<'_>, job: &str) -> Result<Value> {
        let task = self.current(local, job)?;
        let sync = task.sync;
        let reply = match task.events.try_recv() {
            Err(TryRecvError::Empty) => return Ok(json!({"busy":true,"job":job})),
            Err(TryRecvError::Disconnected) => Err(OFFLINE),
            Ok(Ok(Event::Launch(url))) => {
                return Ok(json!({"busy":true,"job":job,"authorizationUrl":url}));
            }
            Ok(reply) => reply,
        };
        self.close(local.label);
        let done = reply.and_then(|event| complete(local, event));
        if sync && let Err(code) = done {
            let _ = reconcile::failed(local.owner, local.root, PROVIDER, code);
        }
        done
    }
}

/// Commit the received action first. A failed cursor write causes an idempotent replay.
fn apply(local: &mut Local<'_>, site: &str, book: Book, round: Round) -> Result<Value> {
    reconcile::active(local.owner, local.root, PROVIDER, site)?;
    match round {
        Round::Idle => Ok(json!({"synced":true})),
        Round::Sent => Ok(json!({"more":true})),
        Round::Incoming(bytes, remaining) => {
            let report = reconcile::inbound(local.owner, &bytes)?;
            reconcile::downloads(
                local.owner,
                local.root,
                PROVIDER,
                remaining,
                &book.delivered,
            )?;
            book.write(&local.scope, site, local.owner.keys()?)?;
            Ok(json!({"more":true,"received":report["received"]}))
        }
        Round::Confirmed(raw) => {
            reconcile::acknowledge(local.owner, local.root, PROVIDER, &raw)?;
            Ok(json!({"synced":true}))
        }
    }
}

/// Store only the matching result. No access token or provider error body enters the webview.
fn complete(local: &mut Local<'_>, event: Event) -> Result<Value> {
    match event {
        Event::Login(site, token) => {
            local.scope.sign_in(site, token)?;
            local.describe()
        }
        Event::Pair(site, book, active) => {
            book.write(&local.scope, &site, local.owner.keys()?)?;
            if active {
                reconcile::pair(local.owner, local.root, PROVIDER, &site)?;
            }
            Ok(json!({"active":active,"pending":!active}))
        }
        Event::Devices(response) => Ok(response),
        Event::Round(site, book, result) => apply(local, &site, book, result),
        Event::Launch(_) => Err(BAD),
    }
}
