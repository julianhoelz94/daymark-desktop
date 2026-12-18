//! Hold a kernel lock by physical file for the entire database lifetime.

use crate::Result;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

/// Only names selected for a real repository may become owners.
fn check_name(path: &Path) -> Result<()> {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default();
    if !extension.eq_ignore_ascii_case("daymark")
        || path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .starts_with(".daymark-stage-")
    {
        return Err("invalid_path");
    }
    Ok(())
}

/// Reject leftover journals before SQLite can perform implicit recovery on the original.
fn reject_sidecars(path: &Path, suffixes: &[&str]) -> Result<()> {
    for suffix in suffixes {
        let mut sidecar = path.as_os_str().to_owned();
        sidecar.push(suffix);
        match std::fs::symlink_metadata(sidecar) {
            Ok(_) => return Err("interrupted"),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(_) => return Err("storage_error"),
        }
    }
    Ok(())
}

/// Confirm that a new file would not inherit an interrupted journal or staging name.
/// The caller still needs atomic no-clobber creation or publication.
///
/// # Errors
/// Returns an error for unsafe names, unresolved access or existing SQLite sidecars.
pub fn check_destination(path: &Path) -> Result<()> {
    check_name(path)?;
    reject_sidecars(path, &["-journal", "-wal", "-shm"])
}

/// Windows byte locks are mandatory. Reserve a byte beyond SQLite's largest possible file.
#[cfg(windows)]
type Lease = file_guard::FileGuard<Box<File>>;

/// Unix leases remain attached to the original open file description.
#[cfg(unix)]
type Lease = File;

/// Deny a competing holder without ever writing a lock file.
#[cfg(windows)]
fn claim(file: File) -> Result<Lease> {
    file_guard::try_lock(Box::new(file), file_guard::Lock::Exclusive, 1usize << 60, 1)
        .map_err(|_| "locked")
}

/// Wait-free, per-open-file lock released on drop or process termination.
#[cfg(all(unix, not(target_os = "macos")))]
fn claim(file: File) -> Result<Lease> {
    file.try_lock().map_err(|_| "locked")?;
    Ok(file)
}

/// Darwin uses a common namespace for flock and SQLite's fcntl locks. Reserve one byte
/// beyond the largest database instead. A read-only descriptor can only share a read lease.
#[cfg(target_os = "macos")]
fn claim(file: File) -> Result<Lease> {
    let kind = if writable_descriptor(&file)? {
        libc::F_WRLCK
    } else {
        libc::F_RDLCK
    };
    set_lease(&file, kind)?;
    Ok(file)
}

/// Use the same nonblocking open-file-description range for acquisition and explicit release.
#[cfg(target_os = "macos")]
fn set_lease(file: &File, kind: libc::c_short) -> Result<()> {
    use std::os::fd::AsRawFd;
    let mut range = libc::flock {
        l_start: 1_i64 << 60,
        l_len: 1,
        l_pid: 0,
        l_type: kind,
        l_whence: libc::SEEK_SET as i16,
    };
    loop {
        // SAFETY: Darwin reads the initialized range synchronously from a live descriptor.
        // F_OFD_SETLK never retains the pointer or waits for another owner.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_OFD_SETLK, &mut range) } == 0 {
            return Ok(());
        }
        match std::io::Error::last_os_error().kind() {
            ErrorKind::Interrupted => continue,
            ErrorKind::WouldBlock | ErrorKind::PermissionDenied => return Err("locked"),
            _ => return Err("storage_error"),
        }
    }
}

/// A read-only lease cannot become a writer if its permissions change after opening.
#[cfg(target_os = "macos")]
fn writable_descriptor(file: &File) -> Result<bool> {
    use rustix::fs::{OFlags, fcntl_getfl};
    fcntl_getfl(file)
        .map(|flags| flags.contains(OFlags::RDWR))
        .map_err(|_| "storage_error")
}

/// Compare device and inode without closing another descriptor on the SQLite file.
#[cfg(unix)]
fn matches(file: &File, path: &Path) -> std::io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let original = file.metadata()?;
    let current = path.metadata()?;
    Ok((original.dev(), original.ino()) == (current.dev(), current.ino()))
}

/// Compare the volume and file index of two simultaneously open Windows handles.
#[cfg(windows)]
fn matches(file: &File, path: &Path) -> std::io::Result<bool> {
    use same_file::Handle;
    Ok(Handle::from_file(file.try_clone()?)? == Handle::from_path(path)?)
}

/// A rollback journal requires permission to create files in the surrounding directory.
#[cfg(unix)]
fn can_create(folder: &Path) -> bool {
    use rustix::fs::{Access, access};
    access(folder, Access::WRITE_OK | Access::EXEC_OK).is_ok()
        && folder
            .metadata()
            .is_ok_and(|metadata| !metadata.permissions().readonly())
}

/// Check the actual Windows directory ACL without creating a test file.
#[cfg(windows)]
fn can_create(folder: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_ADD_FILE: u32 = 2;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x02000000;
    OpenOptions::new()
        .access_mode(FILE_ADD_FILE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(folder)
        .is_ok()
}

/// A physical lease that can outlive a closed connection during protected replacement.
pub struct LockedFile {
    /// Canonical path used for both SQLite access and journal checks.
    path: PathBuf,
    /// Releasing the last locked handle releases the OS lock.
    lease: Lease,
}

impl LockedFile {
    /// Atomically choose an unused filename. Never truncate a prior file or symlink.
    pub(super) fn create(path: &Path) -> Result<Self> {
        check_destination(path)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|e| {
                if e.kind() == ErrorKind::AlreadyExists {
                    "already_exists"
                } else {
                    "storage_error"
                }
            })?;
        let lease = claim(file)?;
        let locked = Self {
            path: path.canonicalize().map_err(|_| "storage_error")?,
            lease,
        };
        locked.check()?;
        Ok(locked)
    }

    /// Claim an existing regular file and check its raw header without invoking SQLite.
    ///
    /// # Errors
    /// Rejects missing files, competing owners, sidecars and incompatible file headers.
    pub fn open(path: &Path) -> Result<Self> {
        let file = Self::acquire(path)?;
        file.check()?;
        Ok(file)
    }

    /// Claim the original without letting SQLite see a potentially hot journal.
    pub(super) fn acquire(path: &Path) -> Result<Self> {
        let locked = Self::opaque(path)?;
        locked.check_header()?;
        Ok(locked)
    }

    /// Encrypted images use the same physical lease but are never opened as SQLite paths.
    pub(super) fn opaque(path: &Path) -> Result<Self> {
        let path = path.canonicalize().map_err(|e| {
            if e.kind() == ErrorKind::NotFound {
                "missing_file"
            } else {
                "storage_error"
            }
        })?;
        check_name(&path)?;
        if !path.is_file() {
            return Err("invalid_path");
        }
        #[cfg(target_os = "macos")]
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .or_else(|_| File::open(&path));
        #[cfg(not(target_os = "macos"))]
        let file = File::open(&path);
        let file = file.map_err(|_| "storage_error")?;
        let locked = Self {
            path,
            lease: claim(file)?,
        };
        locked.check_source()?;
        Ok(locked)
    }

    /// Publish a new encrypted file with no prior owner to replace.
    pub(super) fn publish(path: &Path, stage: tempfile::NamedTempFile) -> Result<Self> {
        check_destination(path)?;
        let lease = claim(stage.as_file().try_clone().map_err(|_| "storage_error")?)?;
        stage
            .persist_noclobber(path)
            .map_err(|_| "already_exists")?;
        let path = path.canonicalize().map_err(|_| "protection_unconfirmed")?;
        let locked = Self { path, lease };
        locked.confirm().map_err(|_| "protection_unconfirmed")?;
        Ok(locked)
    }

    /// Keep both physical leases through replacement. Every error here precedes the rename.
    /// The caller must adopt the new generation before any fallible durability checks.
    pub(super) fn replace(&self, stage: tempfile::NamedTempFile) -> Result<Self> {
        let path = self.path.clone();
        let lease = claim(stage.as_file().try_clone().map_err(|_| "storage_error")?)?;
        self.check()?;
        if !self.allows_write() {
            return Err("read_only");
        }
        replace_stage(stage.into_temp_path(), &path).map_err(|_| "storage_error")?;
        Ok(Self { path, lease })
    }

    /// After publication, confirm directory durability and revalidate the new handle.
    pub(super) fn confirm(&self) -> Result<()> {
        #[cfg(unix)]
        File::open(self.path.parent().ok_or("unsafe_path")?)
            .and_then(|f| f.sync_all())
            .map_err(|_| "storage_error")?;
        self.check()
    }

    /// Check the SQLite signature and rollback journal header bytes before any page access.
    fn check_header(&self) -> Result<()> {
        let mut file: &File = &self.lease;
        if file.metadata().map_err(|_| "storage_error")?.len() == 0 {
            return Err("empty_file");
        }
        let mut bytes = [0u8; 100];
        file.read_exact(&mut bytes).map_err(|_| "corrupt")?;
        if &bytes[..16] != b"SQLite format 3\0" || bytes[18..20] != [1, 1] {
            return Err("unsupported_format");
        }
        Ok(())
    }

    /// Return the resolved name, including any rename completed before acquisition.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Confirm parent and file permissions are suitable for rollback journals.
    pub fn allows_write(&self) -> bool {
        #[cfg(target_os = "macos")]
        if !writable_descriptor(&self.lease).unwrap_or(false) {
            return false;
        }
        self.path.parent().is_some_and(can_create)
            && self
                .path
                .metadata()
                .is_ok_and(|m| !m.permissions().readonly())
            && OpenOptions::new().write(true).open(&self.path).is_ok()
    }

    /// Confirm that replacing this path cannot leave a second hard link to an old revision.
    ///
    /// # Errors
    /// Refuses replacement if the platform cannot establish the file link count.
    pub fn unique(&self) -> Result<bool> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Ok(self.lease.metadata().map_err(|_| "storage_error")?.nlink() == 1)
        }
        #[cfg(windows)]
        {
            let file: &File = &self.lease;
            Ok(winapi_util::file::information(file)
                .map_err(|_| "storage_error")?
                .number_of_links()
                == 1)
        }
    }

    /// Revalidate the held handle against the selected name before use.
    ///
    /// # Errors
    /// Stops on disappearance, replacement, multiple names or unexplained sidecars.
    pub fn check(&self) -> Result<()> {
        self.check_source()?;
        reject_sidecars(&self.path, &["-journal"])?;
        // SQLite locates rollback journals by path. A second hard link can hide
        // an interrupted transaction even after the writer's OS lock is gone.
        if !self.unique()? {
            return Err("unsafe_path");
        }
        Ok(())
    }

    /// Even a recovery source must be in rollback mode and match the original handle.
    pub(super) fn check_source(&self) -> Result<()> {
        if !matches(&self.lease, &self.path).unwrap_or(false) {
            return Err("identity_changed");
        }
        reject_sidecars(&self.path, &["-wal", "-shm"])
    }
}

/// A concurrent process launch can briefly retain a duplicate of the open file description.
/// End the lease at owner shutdown even when the OS has not closed that duplicate yet.
#[cfg(unix)]
impl Drop for LockedFile {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        let _ = set_lease(&self.lease, libc::F_UNLCK);
        #[cfg(not(target_os = "macos"))]
        let _ = self.lease.unlock();
    }
}

/// Keep the same-volume stage until a single atomic rename can replace the verified target.
/// Rust's Windows fallback supports an open destination with delete sharing.
pub(crate) fn replace_stage(file: tempfile::TempPath, destination: &Path) -> std::io::Result<()> {
    let stage = file.keep().map_err(|error| error.error)?;
    if let Err(error) = std::fs::rename(&stage, destination) {
        let _ = std::fs::remove_file(stage);
        return Err(error);
    }
    Ok(())
}

/// Reproduce the descriptor inherited during a concurrent fork without depending on timing.
#[cfg(all(test, unix))]
#[test]
fn closing_the_owner_releases_its_lease_before_a_duplicate_closes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("held.daymark");
    let first = LockedFile::create(&path).unwrap();
    let inherited = first.lease.try_clone().unwrap();
    assert_eq!(LockedFile::opaque(&path).err(), Some("locked"));
    drop(first);
    let next = LockedFile::opaque(&path).unwrap();
    drop(inherited);
    assert_eq!(LockedFile::opaque(&path).err(), Some("locked"));
    drop(next);
    LockedFile::opaque(&path).unwrap();
}
