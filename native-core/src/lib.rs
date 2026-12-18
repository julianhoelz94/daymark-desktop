//! Durable local storage and commands shared by the desktop and isolated test harnesses.

pub mod meetings;
pub mod recovery;
pub mod session;
pub mod storage;

/// Only stable codes cross the WebView boundary. Keep paths and raw SQLite errors private.
pub type Result<T> = std::result::Result<T, &'static str>;

/// Remove database-specific diagnostics at the service boundary.
pub trait DbResult<T> {
    /// Preserve successful values and discard potentially sensitive SQL and file names.
    ///
    /// # Errors
    /// Returns the local storage failure code for any database error.
    fn db(self) -> Result<T>;
}

impl<T> DbResult<T> for rusqlite::Result<T> {
    fn db(self) -> Result<T> {
        self.map_err(|_| "storage_error")
    }
}
