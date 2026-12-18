//! Read a complete peer snapshot, reconcile off network and conditionally replace the exact tag.
use super::{
    METHOD, reconcile,
    remote::{self, Dav},
};
use crate::{Result, storage::Owner};
use std::path::Path;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, TryRecvError},
};
use zeroize::Zeroizing;

/// After a conditional conflict, fetch and merge again before trying the new tag.
const ATTEMPTS: u8 = 3;

/// A network worker only knows about ciphertext. The local owner stays on its normal command queue.
enum Reply {
    /// An absent object is allowed on the first confirmed pairing only.
    Download(Option<(String, Vec<u8>)>),
    /// The server content and fresh validator were read back independently.
    Verified,
}

/// One outstanding HTTP operation carries ownership of its own connection.
type Response = Result<(Dav, Reply)>;

/// Make a bounded worker connection without blocking edits or another destination.
fn start(
    dav: Dav,
    send: impl FnOnce(&Dav) -> Result<Reply> + Send + 'static,
) -> Result<Receiver<Response>> {
    let (writer, reader) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .spawn(move || {
            let reply = send(&dav);
            let _ = writer.send(reply.map(|response| (dav, response)));
        })
        .map_err(|_| "remote_unavailable")?;
    Ok(reader)
}

/// Only the exact submitted journal is acknowledged. Concurrent edits remain queued.
pub(super) struct Job {
    /// Unique capability for one polling loop within the initiating window.
    pub id: String,
    /// Only this window may consume a delivery.
    pub label: String,
    /// Recheck consent after every network response.
    endpoint: String,
    /// Reject a replaced enrollment even at the same endpoint.
    binding: String,
    /// Network-only work is interruptible between requests.
    stop: Arc<AtomicBool>,
    /// Transient immutable acknowledgement candidate.
    sent: Zeroizing<Vec<u8>>,
    /// Next network result, read without blocking the owner.
    receiver: Receiver<Response>,
    /// Limit repeated writes under contention.
    retries: u8,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

impl Job {
    /// Check the live object before preparing any outbound data.
    pub fn start(label: &str, dav: Dav, binding: String) -> Result<Self> {
        Ok(Self {
            binding,
            id: uuid::Uuid::new_v4().to_string(),
            label: label.into(),
            endpoint: dav.destination().to_owned(),
            stop: dav.cancellation(),
            sent: Zeroizing::default(),
            retries: 0,
            receiver: start(dav, |client| client.read().map(Reply::Download))?,
        })
    }

    /// Reject a reset history and keep the original conditional tag for the whole round.
    fn stage(
        &mut self,
        owner: &mut Owner,
        root: &Path,
        dav: Dav,
        copy: Option<(String, Vec<u8>)>,
    ) -> Result<bool> {
        let tag = match copy {
            Some((tag, cipher)) => {
                let remote = Zeroizing::new(owner.keys()?.decrypt(&cipher)?);
                if reconcile::receive_snapshot(owner, root, METHOD, &remote)? {
                    return Ok(true);
                }
                Some(tag)
            }
            None => {
                if reconcile::baseline(owner, root)?.0 {
                    return Err("sync_missing_base");
                }
                None
            }
        };
        self.sent = Zeroizing::new(reconcile::outbound(owner)?);
        let encrypted = owner.keys()?.encrypt(&self.sent)?;
        self.retries += 1;
        let retry = self.retries < ATTEMPTS;
        self.receiver = start(dav, move |client| {
            match client.write(tag.as_deref(), &encrypted) {
                Ok(_) => Ok(Reply::Verified),
                Err("remote_race") if retry => client.read().map(Reply::Download),
                Err(code) => Err(code),
            }
        })?;
        Ok(false)
    }

    /// A disconnected client or a changed local identity cannot advance delivery.
    pub fn poll(&mut self, owner: &mut Owner, root: &Path) -> Result<bool> {
        let response = match self.receiver.try_recv() {
            Ok(reply) => reply,
            Err(TryRecvError::Empty) => return Ok(false),
            Err(_) => return Err("remote_unavailable"),
        };
        if remote::live_binding(root, owner.identity().0)? != self.binding {
            return Err("remote_changed");
        }
        reconcile::active(owner, root, METHOD, &self.endpoint)?;
        let (dav, reply) = response?;
        match reply {
            Reply::Download(copy) => self.stage(owner, root, dav, copy),
            Reply::Verified => {
                reconcile::acknowledge(owner, root, METHOD, &self.sent)?;
                Ok(true)
            }
        }
    }
}
