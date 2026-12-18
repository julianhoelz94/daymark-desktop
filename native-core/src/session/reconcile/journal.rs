//! Map durable local revision groups and original received proposals onto one portable stream.
//! Delivery receipts are committed in the same transaction, including deferred proposals.
use super::{
    BAD,
    wire::{Change, Row},
};
use crate::{DbResult, Result, meetings::timeline};
use rusqlite::{Connection, Transaction, params};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Enumerate changes even when they were held for review and made no live row edits.
pub(super) fn ids(db: &Connection) -> Result<Vec<String>> {
    db.prepare(
        "SELECT change_id FROM revision JOIN change_record USING(change_id)
        LEFT JOIN timeline_event USING(revision)
        WHERE operation='reconcile' OR timeline_event.revision IS NOT NULL
        ORDER BY revision.revision",
    )
    .db()?
    .query_map([], |r| r.get(0))
    .db()?
    .collect::<rusqlite::Result<_>>()
    .db()
}

/// Read a complete assignment set without treating a deadline as a plan.
pub(super) fn days(db: &Connection, id: &str) -> Result<BTreeSet<String>> {
    db.prepare("SELECT day FROM planned_day WHERE occurrence_id=?")
        .db()?
        .query_map([id], |row| row.get(0))
        .db()?
        .collect::<rusqlite::Result<_>>()
        .db()
}

/// Rewind touched assignments while walking local history from newest to oldest.
#[derive(Default)]
struct Plans(BTreeMap<String, BTreeSet<String>>);

impl Plans {
    /// Normalize a batch of assignment inserts and removals to one exact before/after set per occurrence.
    fn rewind(&mut self, db: &Connection, rows: &mut Vec<Row>) -> Result<()> {
        let mut current = BTreeMap::new();
        for row in rows.iter().rev().filter(|row| row.table == "planned_day") {
            let id = row.item()["occurrence_id"].as_str().ok_or(BAD)?;
            let day = row.item()["day"].as_str().ok_or(BAD)?;
            if !self.0.contains_key(id) {
                self.0.insert(id.to_owned(), days(db, id)?);
            }
            let set = self.0.get_mut(id).ok_or(BAD)?;
            current.entry(id.to_owned()).or_insert_with(|| set.clone());
            if row.after.is_null() {
                set.insert(day.to_owned());
            } else {
                set.remove(day);
            }
        }
        rows.retain(|row| row.table != "planned_day");
        for (id, after) in current {
            rows.push(Row {
                table: "plans".into(),
                before: json!({"occurrence_id":id,"days":self.0[&id]}),
                after: json!({"occurrence_id":id,"days":after}),
            });
        }
        Ok(())
    }
}

/// A null database field denotes an absent record.
fn value(raw: Option<String>) -> Result<Value> {
    raw.map_or(Ok(Value::Null), |s| {
        serde_json::from_str(&s).map_err(|_| BAD)
    })
}

/// Load all row edits in the original statement order.
fn rows(db: &Connection, revision: i64) -> Result<Vec<Row>> {
    let mut query = db
        .prepare(
            "SELECT entity,previous,latest FROM timeline_delta
        WHERE revision=? ORDER BY seq",
        )
        .db()?;
    let mut cursor = query.query([revision]).db()?;
    let mut output = vec![];
    while let Some(row) = cursor.next().db()? {
        output.push(Row {
            table: row.get(0).db()?,
            before: value(row.get(1).db()?)?,
            after: value(row.get(2).db()?)?,
        });
    }
    Ok(output)
}

/// Retain the exact source proposal even when a compatible local change was merged.
pub(super) fn actions(db: &Connection) -> Result<Vec<Change>> {
    let mut query = db
        .prepare(
            "SELECT r.revision,r.change_id,e.device_id,e.action,c.affected_id,
        c.base_revision,m.request->'$.proposal'
        FROM revision r JOIN change_record c USING(change_id)
        LEFT JOIN timeline_event e USING(revision)
        LEFT JOIN mutation_receipt m ON c.operation='reconcile' AND m.mutation_id=r.change_id
        WHERE c.operation='reconcile' OR e.revision IS NOT NULL ORDER BY r.revision DESC",
        )
        .db()?;
    let mut cursor = query.query([]).db()?;
    let mut output = Vec::new();
    let mut plans = Plans::default();
    while let Some(row) = cursor.next().db()? {
        let mut deltas = rows(db, row.get(0).db()?)?;
        plans.rewind(db, &mut deltas)?;
        let saved: Option<String> = row.get(6).db()?;
        let change = if let Some(source) = saved {
            serde_json::from_str(&source).map_err(|_| BAD)?
        } else {
            Change {
                id: row.get(1).db()?,
                device: row.get(2).db()?,
                action: row.get(3).db()?,
                target: row.get(4).db()?,
                base: row.get(5).db()?,
                rows: deltas,
                resolves: vec![],
                alternative: None,
            }
        };
        output.push(change);
    }
    output.reverse();
    Ok(output)
}

/// Authoritative local revision for the conflict review and write barrier.
pub(super) fn head(db: &Connection) -> Result<i64> {
    db.query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
        .db()
}

/// Persist original identities even for a deferred or already-satisfied proposal.
pub(super) fn record(
    db: &Transaction<'_>,
    change: &Change,
    blocked: Option<&[String]>,
) -> Result<()> {
    db.execute(
        "INSERT INTO change_record(change_id,history_id,operation,affected_id,base_revision)
        SELECT ?,history_id,'reconcile',?,head_revision FROM repository",
        [&change.id, &change.target],
    )
    .db()?;
    db.execute(
        "INSERT INTO revision(revision,change_id) SELECT head_revision+1,? FROM repository",
        [&change.id],
    )
    .db()?;
    db.execute("UPDATE repository SET head_revision=head_revision+1", [])
        .db()?;
    let request = json!({"kind":"reconcile.v1","mutationId":change.id,"proposal":change});
    db.execute("INSERT INTO mutation_receipt(mutation_id,request,result_revision,result)
        SELECT ?1,?2,head_revision,json_object('repositoryId',repository_id,'revision',head_revision,
        'blocked',json(?3)) FROM repository",
        params![change.id,request.to_string(),json!(blocked).to_string()]).db()?;
    timeline::journal::received(db, &change.device, &change.action)
}

/// Read deferred actions and the exact local groups requiring a choice.
/// Derive closures from later accepted decisions. A point-in-time recovery can
/// remove those decisions without losing the original unresolved comparison.
pub(super) fn pending(db: &Connection) -> Result<Vec<(Change, Vec<String>)>> {
    let mut statement = db
        .prepare(
            "WITH resolved(id) AS (
            SELECT item.value FROM mutation_receipt AS decision,
                json_each(decision.request,'$.proposal.resolves') AS item
            WHERE decision.request->>'kind'='reconcile.v1'
              AND decision.result->>'blocked' IS NULL
        )
        SELECT request->'proposal',result->'blocked' FROM mutation_receipt
        WHERE request->>'kind'='reconcile.v1' AND json_type(result,'$.blocked')='array'
          AND NOT EXISTS (SELECT 1 FROM resolved WHERE resolved.id=mutation_id)
        ORDER BY result_revision",
        )
        .db()?;
    let mut cursor = statement.query([]).db()?;
    let mut pending = Vec::new();
    while let Some(row) = cursor.next().db()? {
        pending.push((
            serde_json::from_str(&row.get::<_, String>(0).db()?).map_err(|_| BAD)?,
            serde_json::from_str(&row.get::<_, String>(1).db()?).map_err(|_| BAD)?,
        ));
    }
    Ok(pending)
}
