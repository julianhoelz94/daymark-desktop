//! Group-level conflict checks and checked resolution proposals.
use super::{
    cleanup, journal, merge, rows,
    wire::{Change, Row},
};
use crate::{DbResult, Result};
use rusqlite::Transaction;
use serde::Deserialize;
use serde_json::{Value, json};

/// Renderer choices never supply row content.
#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Choice {
    /// Keep the local values.
    Local,
    /// Accept the displayed incoming values.
    Remote,
    /// Preserve two competing drafts in a single document.
    Both,
}

/// A candidate atomic change and the local changes holding it for review.
#[derive(Default)]
pub(super) struct Candidate {
    /// Only actual changes relative to the latest reviewed records.
    pub edits: Vec<Row>,
    /// A collision can occur even if a concurrent change is absent from the incoming stream.
    pub blocked: bool,
    /// Local sides of the collision. A checked decision can close these on the other peer.
    pub others: Vec<String>,
}

/// Cross-table checks for a concurrent edit on a removed document or assignment.
fn removed(db: &Transaction<'_>, marker: &Value, other: &Row) -> Result<bool> {
    let id = &marker["id"];
    let item = other.item();
    if marker["kind"] == other.table && item["id"] == *id {
        return Ok(true);
    }
    let related = match marker["kind"].as_str() {
        Some("meeting") if other.table == "reply" => db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM point WHERE id=? AND meeting_id=?)",
                [item["point_id"].as_str(), id.as_str()],
                |r| r.get(0),
            )
            .db()?,
        Some("meeting") => item["meeting_id"] == *id,
        Some("task") if other.table == "plans" => db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM occurrence WHERE id=? AND task_id=?)",
                [item["occurrence_id"].as_str(), id.as_str()],
                |r| r.get(0),
            )
            .db()?,
        Some("task") => item["task_id"] == *id,
        Some("occurrence") => item["occurrence_id"] == *id,
        _ => false,
    };
    Ok(related)
}

/// A carryover and a new reply on its source require human review in either direction.
fn crossed(db: &Transaction<'_>, a: &Row, b: &Row) -> Result<bool> {
    if a.after.is_null() {
        return Ok(false);
    }
    match a.table.as_str() {
        "point_origin" if b.table == "reply" && b.before.is_null() => Ok(a.after["source_id"]
            == b.after["point_id"]
            || a.after["root_id"] == b.after["point_id"]),
        "recycle" if b.table != "recycle" => removed(db, &a.after, b),
        "hours_reminder" if b.table == "hours_reminder" && !b.after.is_null() => {
            Ok(a.after["device_id"] != b.after["device_id"])
        }
        "task_series" if b.table == "task_series" => {
            Ok(a.after["task_id"] == b.item()["task_id"] && a.after["ended"] != b.item()["ended"])
        }
        _ => Ok(false),
    }
}

/// Check independently authored changes, including changes concerning different records.
fn touches(db: &Transaction<'_>, local: &Change, other: &Change) -> Result<bool> {
    for a in &local.rows {
        if !matches!(
            a.table.as_str(),
            "recycle" | "task_series" | "point_origin" | "hours_reminder"
        ) {
            continue;
        }
        for b in &other.rows {
            if crossed(db, a, b)? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Replacing one structural variant may also require withdrawing a sibling row such as
/// the generated successor. Reverse that group explicitly so it is included in the review.
fn structural(db: &Transaction<'_>, left: &Change, right: &Change) -> Result<bool> {
    Ok(cleanup::related(left, right)
        || cleanup::related(right, left)
        || touches(db, left, right)?
        || touches(db, right, left)?)
}

/// A decision about a deadline must not retire an independent status conflict.
fn overlaps(db: &Transaction<'_>, left: &Change, right: &Change) -> Result<bool> {
    for a in &left.rows {
        for b in right.rows.iter().filter(|b| b.table == a.table) {
            if rows::key(db, a)? != rows::key(db, b)? {
                continue;
            }
            if a.item().as_object().is_some_and(|fields| {
                fields
                    .keys()
                    .any(|k| a.before[k] != a.after[k] && b.before[k] != b.after[k])
            }) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Compute three-way proposals without writing to the live tables.
fn propose(db: &Transaction<'_>, change: &Change) -> Result<Candidate> {
    let mut result = Candidate::default();
    for row in rows::grouped(db, &change.rows)? {
        let current = rows::current(db, &row)?;
        let (edit, blocked) = if Some(&current) == change.alternative.as_ref() {
            (
                Row {
                    before: current,
                    ..row
                },
                false,
            )
        } else {
            merge::project(&row, current)?
        };
        result.blocked |= blocked;
        if edit.before != edit.after {
            result.edits.push(edit);
        }
    }
    Ok(result)
}

/// Check row collisions first and then related structural operations on the other branch.
pub(super) fn check(
    db: &Transaction<'_>,
    change: &Change,
    concurrent: &[&Change],
) -> Result<Candidate> {
    let mut result = propose(db, change)?;
    if result.edits.is_empty() {
        return Ok(result);
    }
    for local in concurrent {
        let simultaneous = local.resolves.iter().any(|id| change.resolves.contains(id));
        if simultaneous
            || result.blocked && overlaps(db, local, change)?
            || change.resolves.is_empty() && structural(db, local, change)?
        {
            result.blocked = true;
            result.others.push(local.id.clone());
        }
    }
    Ok(result)
}

/// Recreate the exact alternative, including any associated rows not on the same table.
/// Decisions use the same path for both display and commit.
fn review(db: &Transaction<'_>, source: &Change, others: &[String]) -> Result<Candidate> {
    if others.is_empty() {
        return propose(db, source);
    }
    let mut alternative = source.clone();
    let mut rows = vec![];
    for local in journal::actions(db)?
        .iter()
        .rev()
        .filter(|c| others.contains(&c.id))
    {
        if structural(db, local, source)? || cleanup::competing_filing(db, local, source)? {
            rows.extend(local.rows.iter().rev().map(Row::inverse));
        }
    }
    rows.extend(alternative.rows);
    alternative.rows = rows;
    propose(db, &alternative)
}

/// Return the only changed prose field if both alternatives can safely be displayed together.
fn field(edits: &[Row]) -> Option<String> {
    let [row] = edits else {
        return None;
    };
    let mut fields = row
        .after
        .as_object()?
        .keys()
        .filter(|key| row.after[*key] != row.before[*key]);
    let key = fields.next()?;
    (fields.next().is_none()
        && merge::prose(key)
        && row.before[key].is_string()
        && row.after[key].is_string())
    .then(|| key.clone())
}

/// Collect the actual alternatives for a review, preserving row context for grouped changes.
fn images(rows: &[Row], after: bool) -> Value {
    Value::Array(
        rows.iter()
            .map(|row| json!({"table":row.table,"fields":if after{&row.after}else{&row.before}}))
            .collect(),
    )
}

/// Recompute alternatives whenever the view is opened. Submission verifies the same revision.
pub(super) fn compare(db: &Transaction<'_>) -> Result<Vec<Value>> {
    let mut output = vec![];
    for (change, others) in journal::pending(db)? {
        let candidate = review(db, &change, &others)?;
        output.push(json!({"id":change.id,"action":change.action,"target":change.target,
            "device":change.device,"revision":change.base+1,"text":field(&candidate.edits).is_some(),
            "base":images(&change.rows,false),"local":images(&candidate.edits,false),"remote":images(&candidate.edits,true)}));
    }
    Ok(output)
}

/// Encode a choice relative to the opposite side so that it converges on either peer.
pub(super) fn decide(
    db: &Transaction<'_>,
    source: &Change,
    others: &[String],
    choice: Choice,
) -> Result<(Vec<Row>, Vec<Row>)> {
    let mut live = review(db, source, others)?.edits;
    if choice == Choice::Remote {
        return Ok((live.clone(), live));
    }
    let mut relay = live.iter().rev().map(Row::inverse).collect::<Vec<_>>();
    if choice == Choice::Local {
        return Ok((vec![], relay));
    }
    let key = field(&live).ok_or("invalid_request")?;
    let joined = json!(format!(
        "{}\n\n{}",
        live[0].before[&key].as_str().unwrap_or_default(),
        live[0].after[&key].as_str().unwrap_or_default()
    ));
    live[0].after[&key] = joined.clone();
    relay[0].after[&key] = joined;
    Ok((live, relay))
}
