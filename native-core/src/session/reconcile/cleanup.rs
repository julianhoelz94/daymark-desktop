//! A batch can be clean on one device while another device has linked new work to it.
use super::wire::{Change, Row};

/// This change physically deletes rows, unlike a normal reversible recycle marker.
const REMOVE: &str = "fixture.remove";

/// Match stable owners and foreign keys, including cross-topic and parent references.
fn references(row: &Row, id: &str) -> bool {
    row.after.as_object().is_some_and(|fields| {
        fields
            .iter()
            .any(|(name, value)| (name == "id" || name.ends_with("_id")) && value == id)
    })
}

/// A structural alternative includes the whole reference or the complete original batch.
/// An insert from the batch itself is its baseline, never a competing user reference.
pub(super) fn related(cleanup: &Change, other: &Change) -> bool {
    cleanup.action == REMOVE
        && !other.action.starts_with("fixture.")
        && cleanup.rows.iter().any(|parent| {
            parent.after.is_null()
                && parent.before["id"]
                    .as_str()
                    .is_some_and(|id| other.rows.iter().any(|row| references(row, id)))
        })
}
