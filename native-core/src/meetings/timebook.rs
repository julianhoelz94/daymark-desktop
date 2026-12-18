//! Local daily reports, opt-in reminders and independent focus intervals.
use super::{records::new_id, request};
use crate::{DbResult, Result};
use rusqlite::{Transaction, params};
use serde::Deserialize;
use serde_json::Value;

/// Only calendar days, minutes and record IDs cross the window boundary.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Edit {
    /// Replace the reviewed daily entry.
    Report {
        /// Local day.
        day: Value,
        /// Total including explicit zero.
        minutes: u16,
    },
    /// Designate this installation.
    Remind {
        /// Local wake window.
        mode: String,
    },
    /// Persist the delivery key before presenting a reminder.
    Claim {
        /// The unreported date.
        day: Value,
        /// Same window as the current preference.
        mode: String,
    },
    /// Begin a fresh focus interval, including on resume.
    Start {
        /// Stable open item.
        occurrence_id: Value,
    },
    /// Finish an existing interval.
    Stop {
        /// Exact item that was started.
        occurrence_id: Value,
    },
}

/// A read-only preview has no device, so it can never deliver a notification.
fn device(db: &Transaction<'_>) -> Result<String> {
    let linked: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='device_identity')",
            [],
            |row| row.get(0),
        )
        .db()?;
    if !linked {
        return Ok(String::new());
    }
    db.query_row("SELECT id FROM temp.device_identity", [], |row| row.get(0))
        .db()
}

/// Report daily entries independently from per-device activity, without exposing other profiles.
pub(super) fn view(db: &Transaction<'_>) -> Result<Value> {
    let result:String=db.query_row(
        "SELECT json_object(
        'hours',json((SELECT json_group_object(day,minutes) FROM daily_hours)),
        'mode',coalesce((SELECT mode FROM hours_reminder WHERE device_id=?1),'off'),
        'elsewhere',json(iif(EXISTS(SELECT 1 FROM hours_reminder WHERE device_id<>?1),'true','false')),
        'notices',json((SELECT json_group_array(day ORDER BY day) FROM hours_notice WHERE device_id=?1)),
        'active',(SELECT occurrence_id FROM focus_session WHERE device_id=?1 AND stopped IS NULL),
        'recent',json((SELECT json_group_array(DISTINCT occurrence_id) FROM focus_session WHERE device_id=?1 AND stopped IS NOT NULL)))",
        [device(db)?],|row|row.get(0)
    ).db()?;
    serde_json::from_str(&result).map_err(|_| "storage_error")
}

/// Require an exact session match for stop, and only one live timer per installation.
fn focus(db: &Transaction<'_>, device: &str, occ: &str, start: bool) -> Result<Option<String>> {
    let updated=if start {
        db.execute("INSERT INTO focus_session(id,device_id,occurrence_id,started)
            SELECT ?1,?2,o.id,unixepoch() FROM occurrence o
            JOIN task t ON t.id=o.task_id JOIN topic p ON p.id=t.topic_id
            WHERE o.id=?3 AND t.deleted=0 AND p.archived=0 AND o.status NOT IN ('completed','not_relevant')
            AND NOT EXISTS(SELECT 1 FROM occurrence_skip WHERE occurrence_id=?3)
            AND NOT EXISTS(SELECT 1 FROM focus_session WHERE device_id=?2 AND stopped IS NULL)",params![new_id(),device,occ])
    }else{
        db.execute("UPDATE focus_session SET stopped=max(started,unixepoch()) WHERE device_id=? AND occurrence_id=? AND stopped IS NULL",[device,occ])
    }.db()?;
    if updated != 1 {
        return Err("out_of_scope");
    }
    Ok(Some(occ.into()))
}

/// One device per repository, with no reset of previously delivered day keys.
fn designate(db: &Transaction<'_>, device: &str, mode: &str) -> Result<Option<String>> {
    if mode == "off" {
        let changed = db
            .execute("DELETE FROM hours_reminder WHERE device_id=?", [device])
            .db()?;
        return Ok((changed != 0).then(|| device.into()));
    }
    if !matches!(mode, "evening" | "morning") {
        return Err("invalid_request");
    }
    db.execute("DELETE FROM hours_reminder", []).db()?;
    db.execute("INSERT INTO hours_reminder VALUES(?,?)", [device, mode])
        .db()?;
    Ok(Some(device.into()))
}

/// Serialize check and claim with reports and all other window activity.
fn claim(db: &Transaction<'_>, device: &str, day: &str, mode: &str) -> Result<Option<String>> {
    let changed = db
        .execute(
            "INSERT INTO hours_notice SELECT device_id,?1 FROM hours_reminder
        WHERE device_id=?2 AND mode=?3 AND NOT EXISTS(SELECT 1 FROM daily_hours WHERE day=?1)
        ON CONFLICT(device_id,day) DO NOTHING",
            [day, device, mode],
        )
        .db()?;
    if changed != 1 {
        return Err("out_of_scope");
    }
    Ok(Some(device.into()))
}

/// Validate strict operation shapes before changing any row.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let device = device(db)?;
    match serde_json::from_value(edit.clone()).map_err(|_| "invalid_request")? {
        Edit::Report { day, minutes } => {
            let day = request::day(&day)?;
            if minutes > 1440 {
                return Err("invalid_request");
            }
            let changed=db.execute("INSERT INTO daily_hours VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET minutes=excluded.minutes WHERE minutes<>excluded.minutes",params![day,new_id(),minutes]).db()?;
            if changed == 0 {
                return Ok(None);
            }
            db.query_row("SELECT id FROM daily_hours WHERE day=?", [day], |row| {
                row.get(0)
            })
            .db()
            .map(Some)
        }
        Edit::Remind { mode } => designate(db, &device, &mode),
        Edit::Claim { day, mode } => claim(db, &device, request::day(&day)?, &mode),
        Edit::Start { occurrence_id } => focus(db, &device, request::id(&occurrence_id)?, true),
        Edit::Stop { occurrence_id } => focus(db, &device, request::id(&occurrence_id)?, false),
    }
}
