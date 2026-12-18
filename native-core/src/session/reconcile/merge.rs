//! Pure per-record three-way merge. Never compare wall clocks to choose a winner.
use super::{BAD, rows, wire::Row};
use crate::Result;
use serde_json::{Value, json};
use std::ops::Range;

/// The single contiguous line span changed in one branch.
fn span(base: &[&str], branch: &[&str]) -> (Range<usize>, Range<usize>) {
    let start = base.iter().zip(branch).take_while(|(a, b)| a == b).count();
    let tail = base[start..]
        .iter()
        .rev()
        .zip(branch[start..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    (start..base.len() - tail, start..branch.len() - tail)
}

/// Distinct line edits, including adjacent but non-overlapping replacements, commute.
fn combine(base: &Value, local: &Value, remote: &Value) -> Option<Value> {
    let base = base.as_str()?.split_inclusive('\n').collect::<Vec<_>>();
    let local = local.as_str()?.split_inclusive('\n').collect::<Vec<_>>();
    let remote = remote.as_str()?.split_inclusive('\n').collect::<Vec<_>>();
    let (a, left) = span(&base, &local);
    let (b, right) = span(&base, &remote);
    if a.start == b.start || (a.end > b.start && b.end > a.start) {
        return None;
    }
    let mut edits = [(a, &local[left]), (b, &remote[right])];
    edits.sort_by_key(|(span, _)| span.start);
    let mut lines = base;
    for (range, replacement) in edits.into_iter().rev() {
        lines.splice(range, replacement.iter().copied());
    }
    Some(json!(lines.concat()))
}

/// A competing move of the same original assignment requires an explicit choice.
fn placements(row: &Row, current: &Value) -> Result<(Value, bool)> {
    let base = rows::plans(&row.before)?;
    let local = rows::plans(current)?;
    let remote = rows::plans(&row.after)?;
    if base
        .iter()
        .any(|d| !local.contains(d) && !remote.contains(d))
    {
        return Ok((row.after.clone(), true));
    }
    let mut days = local;
    for date in base.difference(&remote) {
        days.remove(date);
    }
    days.extend(remote.difference(&base).cloned());
    Ok((
        json!({"occurrence_id":current["occurrence_id"],"days":days}),
        false,
    ))
}

/// Only explicit prose fields support concatenation. Preserve opaque JSON rules exactly.
pub(super) fn prose(field: &str) -> bool {
    matches!(field, "text" | "note" | "decision" | "title")
}

/// Per-field merge keeps concurrent changes to different columns of one record.
fn fields(row: &Row, current: &Value) -> Result<(Value, bool)> {
    let mut result = current.clone();
    let mut blocked = false;
    for (field, remote) in row.after.as_object().ok_or(BAD)? {
        let base = &row.before[field];
        let local = &current[field];
        if remote == base || local == remote {
            continue;
        }
        if local != base {
            if prose(field)
                && let Some(merged) = combine(base, local, remote)
            {
                result[field] = merged;
                continue;
            }
            blocked = true;
        }
        result[field] = remote.clone();
    }
    Ok((result, blocked))
}

/// A deletion cannot commute with a later edit. Recycle revisions are local ordinals.
fn structural(row: &Row, current: &Value) -> bool {
    match row.table.as_str() {
        "task" | "reply" => current["deleted"] != row.after["deleted"],
        "task_series" => current["ended"] != row.after["ended"],
        _ => false,
    }
}

/// Compute a tentative after image even on conflict. It is never committed without a choice.
fn projected(row: &Row, current: &Value) -> Result<(Value, bool)> {
    if row.before == row.after || current == &row.after {
        return Ok((current.clone(), false));
    }
    if current == &row.before {
        return Ok((row.after.clone(), false));
    }
    if row.table == "plans" {
        return placements(row, current);
    }
    if row.table == "recycle" && !current.is_null() {
        return Ok((
            if row.after.is_null() {
                Value::Null
            } else {
                current.clone()
            },
            false,
        ));
    }
    if row.table == "daily_hours"
        && !current.is_null()
        && current["minutes"] == row.after["minutes"]
    {
        let mut result = current.clone();
        if result["id"].as_str() > row.after["id"].as_str() {
            result["id"] = row.after["id"].clone();
        }
        return Ok((result, false));
    }
    if current.is_null() || row.after.is_null() || row.before.is_null() || structural(row, current)
    {
        return Ok((row.after.clone(), true));
    }
    fields(row, current)
}

/// Return the checked proposal relative to this repository's current record.
pub(super) fn project(row: &Row, current: Value) -> Result<(Row, bool)> {
    let (after, blocked) = projected(row, &current)?;
    Ok((
        Row {
            table: row.table.clone(),
            before: current,
            after,
        },
        blocked,
    ))
}
