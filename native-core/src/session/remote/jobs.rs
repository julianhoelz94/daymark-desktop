//! Independently cancellable background work per bound repository and provider.
use super::http::Net;
use crate::Result;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
};

/// No owner handle or SQL connection crosses the background job boundary.
struct Task {
    /// Originating window, or empty for a scheduled run.
    label: String,
    /// Revoke all subsequent sends, including after a blocking read.
    stop: Arc<AtomicBool>,
    /// Fingerprint of the unique authorization state, retained only during browser consent.
    consent: Option<String>,
    /// Join only after completion, outside network operations.
    worker: JoinHandle<Result<()>>,
}

/// Background jobs live no longer than the application registry.
#[derive(Default)]
pub(in crate::session) struct Jobs {
    /// Keyed by the trusted local provider namespace.
    active: HashMap<PathBuf, Task>,
    /// Last job result by destination. Persist backup failures separately for retry.
    failures: HashMap<PathBuf, &'static str>,
    /// A successful download can acknowledge a local save without exposing its path.
    pub(super) downloads: std::collections::HashSet<PathBuf>,
    /// Service substitutions are compiled only in the disposable test process.
    #[cfg(test)]
    pub(super) wire: Option<Net>,
}

impl Jobs {
    /// Closing a window also abandons an unfinished OAuth dialog.
    pub(in crate::session) fn cancel(&self, label: &str) {
        for task in self.active.values().filter(|task| task.label == label) {
            task.stop.store(true, Ordering::Release);
        }
    }

    /// Associate a new listener with the host launch that requested it.
    pub(super) fn bind_browser(&mut self, dir: &Path, url: &str) {
        if let Some(task) = self.active.get_mut(dir) {
            task.consent = Some(super::digest(url.as_bytes()));
        }
    }

    /// Explicit cancellation never erases a remote file or acknowledges a pending transfer.
    pub(super) fn stop(&mut self, dir: &Path) {
        if let Some(task) = self.active.get(dir) {
            task.stop.store(true, Ordering::Release)
        }
        self.failures.remove(dir);
        self.downloads.remove(dir);
    }

    /// Never wait for a live request on the registry thread.
    pub(super) fn busy(&mut self, dir: &Path) -> bool {
        if self
            .active
            .get(dir)
            .is_some_and(|job| !job.worker.is_finished())
        {
            return true;
        }
        if let Some(job) = self.active.remove(dir)
            && let Err(error) = job.worker.join().unwrap_or(Err("remote_unavailable"))
        {
            self.failures.insert(dir.into(), error);
        }
        false
    }

    /// Include completion failures even when an attempted enrollment created no profile.
    pub(super) fn error(&self, dir: &Path) -> Option<&'static str> {
        self.failures.get(dir).copied()
    }

    /// Start exactly one job for one namespace. Use a fresh cancellation token on each attempt.
    pub(super) fn start(
        &mut self,
        dir: PathBuf,
        label: &str,
        work: impl FnOnce(Net, &Path) -> Result<()> + Send + 'static,
    ) -> Result<()> {
        if self.busy(&dir) {
            return Err("remote_busy");
        }
        self.failures.remove(&dir);
        self.downloads.remove(&dir);
        let net = Net::default();
        #[cfg(test)]
        let net = if let Some(mock) = &self.wire {
            Net {
                send: mock.send.clone(),
                ..net
            }
        } else {
            net
        };
        let stop = net.stop.clone();
        let path = dir.clone();
        let worker = thread::Builder::new()
            .spawn(move || work(net, &path))
            .map_err(|_| "remote_unavailable")?;
        self.active.insert(
            dir,
            Task {
                label: label.into(),
                stop,
                worker,
                consent: None,
            },
        );
        Ok(())
    }
}

impl crate::session::Sessions {
    /// Stop only the pending sign-in whose host browser could not be opened.
    pub fn browser_unavailable(&self, label: &str, url: &str) {
        let consent = super::digest(url.as_bytes());
        for task in self.remote.active.values() {
            if task.label == label && task.consent.as_ref() == Some(&consent) {
                task.stop.store(true, Ordering::Release);
            }
        }
    }
}
