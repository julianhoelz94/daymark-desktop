//! Atomic, device-local journal of settings, pending versions and verified deliveries.

use super::archive;
use crate::{DbResult, Result, storage::Owner};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Milliseconds in an elapsed hour. Time-zone changes cannot repeat an interval.
pub(super) const HOUR: u64 = 3_600_000;

/// The catalog is outside the live repository and never follows a transferred database.
const UNAVAILABLE: &str = "schedule_unavailable";

/// Frequency and the number of occupied UTC periods retained independently.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Policy {
    /// Elapsed hours per check.
    interval_hours: u32,
    /// Distinct UTC dates.
    pub daily: u32,
    /// Distinct Monday-based weeks.
    pub weekly: u32,
    /// Distinct Gregorian months.
    pub monthly: u32,
}

impl Policy {
    /// Validate settings both on user input and after reading persistent state.
    pub fn next(&self, time: u64) -> Result<u64> {
        if !(1..=8760).contains(&self.interval_hours)
            || [self.daily, self.weekly, self.monthly]
                .iter()
                .any(|n| *n > 10000)
        {
            return Err("invalid_request");
        }
        Ok(time.saturating_add(u64::from(self.interval_hours) * HOUR))
    }
}

/// A revision number alone is ambiguous after restoring and editing another branch.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Source {
    /// Stable identifier of the committed change at this head.
    pub change: String,
    /// User-facing revision of the snapshot.
    pub revision: i64,
    /// UTC slot actually captured. Missed intervals never receive fictitious times.
    pub time: u64,
    /// Calendar bucket computed once and unaffected by later timezone changes.
    pub month: String,
}

impl Source {
    /// Use SQLite's UTC calendar for leap years and Gregorian month transitions.
    pub fn read(db: &Connection, time: u64) -> Result<Self> {
        db.query_row(
            "SELECT head_revision,coalesce(change_id,''),strftime('%Y-%m',?1/1000,'unixepoch')
            FROM repository JOIN revision ON revision=head_revision",
            [time as i64],
            |row| {
                Ok(Self {
                    revision: row.get(0)?,
                    change: row.get(1)?,
                    time,
                    month: row.get(2)?,
                })
            },
        )
        .db()
    }
}

/// Delivery ownership and identity are stored in the local catalog, never inferred from filenames.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Version {
    /// Random immutable version ID reused during retries.
    pub id: String,
    /// A named committed source revision.
    pub source: Source,
    /// SHA-256 of the entire published envelope, including its stored checksum.
    pub digest: String,
    /// Manual copies never enter automatic rotation.
    pub manual: bool,
    /// User protection remains in force across retention changes.
    pub pinned: bool,
}

/// Settings and verified history of exactly one enrolled folder.
#[derive(Serialize, Deserialize)]
pub(super) struct Destination {
    /// Device-local UUID, also the removable-media marker and owned filename namespace.
    pub id: String,
    /// Canonical host-selected folder.
    pub folder: PathBuf,
    /// Per-destination configuration.
    pub policy: Policy,
    /// Next UTC attempt.
    pub next: u64,
    /// Captured but not yet acknowledged.
    pub pending: Option<Version>,
    /// Stable diagnostic code for this destination only.
    pub failure: Option<String>,
    /// Resume pruning after a crash or removable-drive failure.
    pub rotate: bool,
    /// Commit order provides a deterministic tie break for identical clock readings.
    pub history: Vec<Version>,
}

impl Destination {
    /// Fresh enrollment always defaults to a daily backup on change.
    fn new(folder: PathBuf, time: u64) -> Result<Self> {
        let id = Uuid::new_v4().to_string();
        archive::mark(&folder, &id)?;
        let policy = Policy {
            interval_hours: 24,
            daily: 14,
            weekly: 8,
            monthly: 12,
        };
        Ok(Self {
            id,
            folder,
            next: time,
            policy,
            pending: None,
            failure: None,
            rotate: false,
            history: vec![],
        })
    }

    /// Check once regardless of how many intervals passed while asleep.
    pub fn due(&self, time: u64) -> bool {
        self.next <= time || self.pending.is_some() || self.rotate
    }

    /// Skip a never-edited empty repository and repeated checks of the same head.
    pub fn changed(&self, source: &Source) -> bool {
        self.history
            .last()
            .map_or(source.revision != 0, |v| v.source.change != source.change)
    }

    /// Present only trusted version locations. Disconnected folders require no probing to list.
    fn report(&self) -> Value {
        let history: Vec<_> = self
            .history
            .iter()
            .rev()
            .map(|v| {
                json!({
                    "id":v.id,"time":v.source.time,"revision":v.source.revision,"manual":v.manual,
                    "pinned":v.pinned,"location":archive::path(self,v)
                })
            })
            .collect();
        json!({"id":self.id,"location":self.folder,"policy":self.policy,
            "next":self.next,"failure":self.failure,"history":history,
            "pending":self.pending.as_ref().map(|v|v.source.revision)})
    }
}

/// Bound to the logical IDs and canonical original path to avoid transferring device authority.
pub(super) struct Catalog {
    /// Contents persist independently of the portable database.
    pub root: PathBuf,
    /// Active targets in user enrollment order.
    pub targets: Vec<Destination>,
    /// Exclude other updates while state and destination publication are being reconciled.
    _lock: File,
}

impl Catalog {
    /// A new location or copied repository starts with fresh local ownership.
    pub fn open(owner: &mut Owner, root: &Path, time: u64) -> Result<Self> {
        let trial: bool = owner
            .connection(true)?
            .query_row("SELECT EXISTS(SELECT 1 FROM trial_batch)", [], |r| r.get(0))
            .db()?;
        if trial {
            return Err("read_only");
        }
        let (repo, history) = owner.identity();
        let key = format!("{repo}/{history}/{}", owner.path().to_string_lossy());
        let root = root.join(format!("{:x}", Sha256::digest(key.as_bytes())));
        fs::create_dir_all(&root).map_err(|_| UNAVAILABLE)?;
        let root = root.canonicalize().map_err(|_| UNAVAILABLE)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(root.join("catalog.lock"))
            .map_err(|_| UNAVAILABLE)?;
        lock.try_lock().map_err(|_| UNAVAILABLE)?;
        let mut catalog = Self {
            root,
            targets: vec![],
            _lock: lock,
        };
        catalog.load(time)?;
        Ok(catalog)
    }

    /// An empty saved list means all destinations were deliberately removed.
    fn load(&mut self, time: u64) -> Result<()> {
        let path = self.root.join("schedule.json");
        if !path.try_exists().map_err(|_| UNAVAILABLE)? {
            let folder = self.root.join("Local");
            fs::create_dir_all(&folder).map_err(|_| UNAVAILABLE)?;
            self.add(&folder, time)?;
            return self.save();
        }
        self.targets = serde_json::from_reader(File::open(path).map_err(|_| UNAVAILABLE)?)
            .map_err(|_| UNAVAILABLE)?;
        for dest in &self.targets {
            dest.policy.next(time)?;
            valid_id(&dest.id)?;
            for item in dest.history.iter().chain(&dest.pending) {
                valid_id(&item.id)?;
            }
        }
        Ok(())
    }

    /// Flush a complete replacement on the catalog volume before changing the visible name.
    pub fn save(&self) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(&self.root).map_err(|_| UNAVAILABLE)?;
        serde_json::to_writer(&mut file, &self.targets).map_err(|_| UNAVAILABLE)?;
        file.as_file().sync_all().map_err(|_| UNAVAILABLE)?;
        file.persist(self.root.join("schedule.json"))
            .map_err(|_| UNAVAILABLE)?;
        archive::sync_folder(&self.root)
    }

    /// Enroll only an existing folder. Missing mount points must never be recreated automatically.
    pub fn add(&mut self, path: &Path, time: u64) -> Result<()> {
        let folder = path.canonicalize().map_err(|_| "destination_unavailable")?;
        if !folder.is_dir() || self.targets.iter().any(|d| d.folder == folder) {
            return Err("unsafe_path");
        }
        self.targets.push(Destination::new(folder, time)?);
        Ok(())
    }

    /// Resolve a renderer-supplied ID strictly within the current catalog.
    pub fn target(&mut self, id: &str) -> Result<&mut Destination> {
        self.targets
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or("invalid_request")
    }

    /// Queue the exact verified artifact before attempting any external write.
    pub fn enqueue(&mut self, id: &str, job: Result<Version>) -> Result<()> {
        match job {
            Ok(item) => {
                self.target(id)?.pending = Some(item);
                self.save()
            }
            Err(error) => self.fail(id, error),
        }
    }

    /// Store stable error codes, never a native error or raw diagnostic.
    pub fn fail(&mut self, id: &str, code: &str) -> Result<()> {
        self.target(id)?.failure = Some(code.to_owned());
        self.save()
    }

    /// Cancel future delivery without touching any version in the selected folder.
    pub fn remove(&mut self, id: &str) -> Result<()> {
        let pending = self.target(id)?.pending.clone();
        self.targets.retain(|d| d.id != id);
        self.save()?;
        if let Some(item) = pending {
            self.release(&item);
        }
        Ok(())
    }

    /// Release only private queue bytes whose last delivery completed or was cancelled.
    pub fn release(&self, item: &Version) {
        if !self
            .targets
            .iter()
            .filter_map(|t| t.pending.as_ref())
            .any(|p| p.id == item.id)
        {
            archive::release(&self.root, item);
        }
    }

    /// Report each target independently even when one has failed.
    pub fn report(&self) -> Value {
        json!({"destinations":self.targets.iter().map(Destination::report).collect::<Vec<_>>()})
    }
}

/// Never permit a modified catalog entry to escape through a filename component.
fn valid_id(id: &str) -> Result<()> {
    if !Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
        return Err(UNAVAILABLE);
    }
    Ok(())
}
