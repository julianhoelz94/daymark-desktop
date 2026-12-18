//! Agenda library, explicit carryover and anchored schedules, under one checked transaction.

mod catalogue;
mod postpone;
mod series;

use super::{
    agenda::{append, create, only},
    records::new_id,
    request::{day, id, text},
    stored,
    taskflow::calendar,
};
use crate::{DbResult, Result};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};

/// Malformed command shape or invalid selection type.
const INVALID: &str = "invalid_request";
/// An identity is missing or belongs to a different owner.
const SCOPE: &str = "out_of_scope";
/// The selected meeting is unavailable or the operation would duplicate an earlier one.
const SELECTION: &str = "invalid_selection";

/// Validate the source independently of completion. Corrections can follow a meeting's end.
fn meeting<'a>(db: &Transaction<'_>, edit: &'a Value) -> Result<&'a str> {
    let meeting = id(&edit["meetingId"])?;
    let live: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM meeting m WHERE m.id=? AND NOT EXISTS
        (SELECT 1 FROM recycle r WHERE r.kind='meeting' AND r.id=m.id))",
            [meeting],
            |r| r.get(0),
        )
        .db()?;
    if !live {
        return Err(SCOPE);
    }
    Ok(meeting)
}

/// Validate commands within the same transaction as the revision and replay receipt.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    match edit["kind"].as_str() {
        Some("template") => catalogue::put(db, edit),
        Some("moveTemplate") => catalogue::reorder(db, edit),
        Some("archive") => catalogue::archive(db, edit).map(Some),
        Some("suggest") => catalogue::accept(db, edit).map(Some),
        Some("postpone") => postpone::apply(db, edit).map(Some),
        Some("reschedule") => series::reschedule(db, edit),
        Some("repeat") => series::schedule(db, edit).map(Some),
        _ => Err(INVALID),
    }
}

/// Project persisted metadata only. Suggestion lookups run exclusively at explicit acceptance.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    let encoded:String=db.query_row(
        "SELECT json_object(
            'citations',json((SELECT json_group_array(json_object(
                'pointId',point_id,'templateId',template_id,'title',title,
                'category',category,'guidance',guidance,'version',version
            ) ORDER BY rowid) FROM point_template
              WHERE point_id NOT IN (SELECT id FROM point WHERE meeting_id IN
                 (SELECT id FROM recycle WHERE kind='meeting')))),
            'origins',json((SELECT json_group_array(json_object(
                'pointId',point_id,'sourceId',source_id,'rootId',root_id,'destinationId',destination_id
            ) ORDER BY rowid) FROM point_origin)),
            'series',json((SELECT json_group_array(json_object(
                'meetingId',meeting_id,'seriesId',series_id,'originalDay',original_day,'cadence',cadence
            ) ORDER BY original_day,meeting_id) FROM meeting_series
              WHERE meeting_id NOT IN (SELECT id FROM recycle WHERE kind='meeting')))
        )",[],|r|r.get(0)).db()?;
    let mut view = stored(&encoded)?;
    view["templates"] = Value::Array(catalogue::list(db)?);
    Ok(view)
}
