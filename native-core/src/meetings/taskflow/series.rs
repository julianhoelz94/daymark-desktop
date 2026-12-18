//! Persist an immutable cadence and bounded generation cursor on the task identity.
use super::{INVALID, SCOPE, calendar};
use crate::{DbResult, Result, meetings::request};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Builder;

/// At most this many missed dates in one generation transaction.
const BATCH: usize = 128;

/// Only generation can change, never previously materialized work.
#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Missed {
    /// Keep a single overdue item.
    One,
    /// Keep a distinct item per missed date.
    All,
}

/// User-defined cadence. Start and stop are inclusive dates.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    /// Calendar unit.
    frequency: String,
    /// Positive count of units.
    interval: u32,
    /// Weekdays in Monday-first numbering.
    weekdays: Vec<u32>,
    /// Original anchor before any moves.
    start: String,
    /// Optional final allowed day.
    stop: Option<String>,
    /// Per-series backlog preference.
    missed: Missed,
}

/// State independent of any instance's current plans.
struct Series {
    /// Stable schedule.
    rule: Rule,
    /// Calendar dates already accounted for.
    through: String,
    /// An explicit user instruction to stop.
    ended: bool,
}

/// Check stop separately so an unselected anchor cannot produce an empty series.
fn first(rule: &Rule) -> Result<String> {
    let day = calendar::initial(&rule.start, &rule.frequency, rule.interval, &rule.weekdays)?;
    if let Some(stop) = &rule.stop {
        request::day(&Value::from(stop.as_str()))?;
        if *stop < day {
            return Err("invalid_date");
        }
    }
    Ok(day)
}

/// Find the next scheduled day strictly after the cursor, respecting the inclusive stop.
fn following(series: &Series) -> Result<Option<String>> {
    let rule = &series.rule;
    let date = calendar::next(
        &rule.start,
        &series.through,
        &rule.frequency,
        rule.interval,
        &rule.weekdays,
    )?;
    Ok(date.filter(|d| rule.stop.as_ref().is_none_or(|stop| d <= stop)))
}

/// Load the current cursor in the writer transaction. Hidden instances never participate.
fn load(db: &Transaction<'_>, task: &str) -> Result<Series> {
    let (json,through,ended):(String,String,bool)=db.query_row(
        "SELECT rule,through_day,ended FROM task_series JOIN task ON id=task_id WHERE task_id=? AND deleted=0",
        [task], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))
    ).optional().db()?.ok_or(SCOPE)?;
    let rule = serde_json::from_str(&json).map_err(|_| "corrupt")?;
    Ok(Series {
        rule,
        through,
        ended,
    })
}

/// Persist changes, leaving unchanged catch-up requests as no-ops.
fn store(db: &Transaction<'_>, task: &str, series: &Series) -> Result<Option<String>> {
    let raw = serde_json::to_string(&series.rule).map_err(|_| INVALID)?;
    let count = db
        .execute(
            "UPDATE task_series SET rule=?1, through_day=?2, ended=?3
        WHERE task_id=?4 AND (rule<>?1 OR through_day<>?2 OR ended<>?3)",
            params![raw, series.through, series.ended, task],
        )
        .db()?;
    Ok((count > 0).then(|| task.to_owned()))
}

/// Create one independently planned instance. The unique task/key pair also protects retries.
fn generate(db: &Transaction<'_>, task: &str, date: &str) -> Result<()> {
    // Two offline completions refer to the same calendar instance. Use the existing
    // UUID layout with opaque, domain-separated bytes derived from its stable key.
    let digest = Sha256::digest(format!("daymark/occurrence/v1/{task}/{date}"));
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    let id = Builder::from_random_bytes(bytes).into_uuid().to_string();
    db.execute(
        "INSERT INTO occurrence(id,task_id,original_key) VALUES(?,?,?)",
        [&id, task, date],
    )
    .db()?;
    db.execute(
        "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)",
        [&id, date],
    )
    .db()?;
    Ok(())
}

/// Materialize explicitly requested missed dates, in bounded, restartable batches.
fn catch_up(db: &Transaction<'_>, task: &str, series: &mut Series, today: &str) -> Result<()> {
    if series.ended || series.rule.missed != Missed::All {
        return Ok(());
    }
    for _ in 0..BATCH {
        let Some(date) = following(series)?.filter(|d| d.as_str() <= today) else {
            break;
        };
        generate(db, task, &date)?;
        series.through = date;
    }
    Ok(())
}

/// Start from one open instance. Preserve existing assignments and the separate deadline.
pub(super) fn start(db: &Transaction<'_>, edit: &Value, today: &str) -> Result<Option<String>> {
    let target = request::id(&edit["occurrenceId"])?;
    let rule: Rule = serde_json::from_value(edit["rule"].clone()).map_err(|_| INVALID)?;
    let through = first(&rule)?;
    let task: String = db
        .query_row(
            "SELECT t.id FROM task t JOIN occurrence o ON o.task_id=t.id
         WHERE o.id=? AND o.original_key IS NULL AND t.deleted=0
           AND o.status NOT IN ('completed','not_relevant')
           AND (SELECT count(*) FROM occurrence WHERE task_id=t.id)=1",
            [target],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(SCOPE)?;
    db.execute(
        "UPDATE occurrence SET original_key=? WHERE id=?",
        [&through, target],
    )
    .db()?;
    db.execute(
        "INSERT INTO planned_day(occurrence_id,day)
       SELECT ?1,?2 WHERE NOT EXISTS (SELECT 1 FROM planned_day WHERE occurrence_id=?1)",
        [target, &through],
    )
    .db()?;
    let mut series = Series {
        rule,
        through,
        ended: false,
    };
    catch_up(db, &task, &mut series, today)?;
    let raw = serde_json::to_string(&series.rule).map_err(|_| INVALID)?;
    db.execute(
        "INSERT INTO task_series(task_id,rule,through_day) VALUES(?,?,?)",
        [&task, &raw, &series.through],
    )
    .db()?;
    Ok(Some(task))
}

/// Change future generation only. Do not replay dates intentionally skipped under the old policy.
pub(super) fn policy(db: &Transaction<'_>, edit: &Value, today: &str) -> Result<Option<String>> {
    let task = request::id(&edit["taskId"])?;
    let mut series = load(db, task)?;
    let policy: Missed = serde_json::from_value(edit["missed"].clone()).map_err(|_| INVALID)?;
    if series.ended {
        return Err(SCOPE);
    }
    if series.rule.missed != policy {
        if policy == Missed::All && series.through.as_str() < today {
            series.through = today.to_owned();
        }
        series.rule.missed = policy;
    }
    store(db, task, &series)
}

/// Reconnect while additional dates are due. No generated instance means no revision.
pub(super) fn sync(db: &Transaction<'_>, task: &str, today: &str) -> Result<Option<String>> {
    let mut series = load(db, task)?;
    catch_up(db, task, &mut series, today)?;
    store(db, task, &series)
}

/// Generate at most one successor when the final open occurrence closes.
pub(super) fn advance(db: &Transaction<'_>, task: &str, today: &str) -> Result<()> {
    let mut series = load(db, task)?;
    let pending: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM occurrence
        WHERE task_id=? AND status NOT IN ('completed','not_relevant')
        AND id NOT IN (SELECT occurrence_id FROM occurrence_skip))",
            [task],
            |row| row.get(0),
        )
        .db()?;
    if series.ended || pending {
        return Ok(());
    }
    if series.rule.missed == Missed::One && series.through.as_str() < today {
        series.through = today.to_owned();
    }
    if let Some(date) = following(&series)? {
        generate(db, task, &date)?;
        series.through = date;
    }
    store(db, task, &series)?;
    Ok(())
}

/// End generation and retire only open instances. Past closed work remains reviewable.
pub(super) fn end(db: &Transaction<'_>, task: &str, deleting: bool) -> Result<()> {
    db.execute("UPDATE task_series SET ended=1 WHERE task_id=?", [task])
        .db()?;
    let sql = if deleting {
        "INSERT OR IGNORE INTO occurrence_skip SELECT id FROM occurrence WHERE task_id=?
         AND status NOT IN ('completed','not_relevant')"
    } else {
        "UPDATE occurrence SET status='not_relevant' WHERE task_id=? AND status NOT IN ('completed','not_relevant')
         AND id NOT IN (SELECT occurrence_id FROM occurrence_skip)"
    };
    db.execute(sql, [task]).db()?;
    Ok(())
}
