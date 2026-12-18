//! Bounded, explicitly previewed recurring meetings with independent identities and content.

use super::{
    DbResult, INVALID, OptionalExtension, Result, SELECTION, Transaction, Value, calendar, create,
    day, json, meeting, new_id, only,
};

/// Change just this meeting's displayed date, including for previously completed meetings.
pub(super) fn reschedule(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    only(edit, &["kind", "meetingId", "day"])?;
    let target = meeting(db, edit)?;
    let date = day(&edit["day"])?;
    let count = db
        .execute(
            "UPDATE meeting SET day=?1 WHERE id=?2 AND day IS NOT ?1",
            [date, target],
        )
        .db()?;
    Ok((count > 0).then(|| target.to_owned()))
}

/// Resolve the anchor from the saved meeting. No caller-supplied recurrence title or owner.
fn anchor(db: &Transaction<'_>, target: &str) -> Result<Value> {
    db.query_row(
        "SELECT topic_id,title,day FROM meeting m WHERE m.id=? AND day IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM meeting_series s WHERE s.meeting_id=m.id)",
        [target],
        |r| {
            Ok(json!({
                "topicId":r.get::<_,String>(0)?,
                "title":r.get::<_,String>(1)?,
                "day":r.get::<_,String>(2)?
            }))
        },
    )
    .optional()
    .db()?
    .ok_or(SELECTION)
}

/// Check every previewed day against the original calendar anchor. Skips never shift the cadence.
fn validate(start: &str, cadence: &str, days: &[Value]) -> Result<()> {
    if !matches!(cadence, "daily" | "weekly" | "monthly" | "yearly")
        || !(1..=52).contains(&days.len())
    {
        return Err(INVALID);
    }
    let mut date = start.to_owned();
    let mut dates = days.iter();
    let mut selected = dates.next();
    for _ in 0..52 {
        let Some(wanted) = selected else {
            return Ok(());
        };
        date = calendar::next(start, &date, cadence, 1, &[])?.ok_or("invalid_date")?;
        if date == day(wanted)? {
            selected = dates.next();
        }
    }
    if selected.is_some() {
        return Err("invalid_date");
    }
    Ok(())
}

/// Persist a stable origin date even if the displayed date later changes.
fn member(
    db: &Transaction<'_>,
    target: &str,
    series: &str,
    original: &str,
    cadence: &str,
) -> Result<()> {
    db.execute(
        "INSERT INTO meeting_series(meeting_id,series_id,original_day,cadence) VALUES(?,?,?,?)",
        [target, series, original, cadence],
    )
    .db()?;
    Ok(())
}

/// Generate only confirmed dates. Every meeting starts as a separate empty discussion.
pub(super) fn schedule(db: &Transaction<'_>, edit: &Value) -> Result<String> {
    only(edit, &["kind", "meetingId", "cadence", "dates"])?;
    let target = meeting(db, edit)?;
    let mut seed = anchor(db, target)?;
    let start = day(&seed["day"])?;
    let cadence = edit["cadence"].as_str().ok_or(INVALID)?;
    let dates = edit["dates"].as_array().ok_or(INVALID)?;
    validate(start, cadence, dates)?;
    let series = new_id();
    member(db, target, &series, start, cadence)?;
    for date in dates {
        seed["day"] = date.clone();
        let occurrence = create(db, &seed)?;
        member(db, &occurrence, &series, day(date)?, cadence)?;
    }
    Ok(target.to_owned())
}
