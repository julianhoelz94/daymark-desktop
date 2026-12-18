//! One checked SQLite transaction per delivery or explicit review decision.
use super::{
    decisions::{self, Choice},
    journal, rows,
    wire::{Change, Packet, Row},
};
use crate::{
    DbResult, Result,
    meetings::{self, device, timeline},
    storage,
};
use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

/// Preserve existing slots per question, using stable origin order for concurrent replies.
fn sequence(db: &Transaction<'_>, point: &str, known: &[Change]) -> Result<()> {
    let mut replies = db
        .prepare("SELECT rowid,id FROM reply WHERE point_id=? ORDER BY rowid")
        .db()?
        .query_map([point], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    let mut order = BTreeMap::new();
    for change in known {
        for row in &change.rows {
            if row.table == "reply" && row.before.is_null() && row.after["point_id"] == point {
                order
                    .entry(row.after["id"].as_str().unwrap_or_default())
                    .or_insert((change.base, &change.id));
            }
        }
    }
    let slots = replies.iter().map(|(index, _)| *index).collect::<Vec<_>>();
    replies.sort_by_key(|(_, id)| order.get(id.as_str()));
    if replies.iter().map(|r| r.0).eq(slots.iter().copied()) {
        return Ok(());
    }
    db.execute("UPDATE reply SET rowid=-rowid WHERE point_id=?", [point])
        .db()?;
    for (slot, (_, id)) in slots.into_iter().zip(replies) {
        db.execute("UPDATE reply SET rowid=? WHERE id=?", (slot, id))
            .db()?;
    }
    Ok(())
}

/// All rows in an origin action succeed together or roll back together.
fn write(db: &Transaction<'_>, edits: &[Row]) -> Result<()> {
    for edit in edits {
        rows::apply(db, edit)?;
    }
    Ok(())
}

/// A successful database check and a usable projection precede the commit.
fn commit(db: Transaction<'_>) -> Result<()> {
    storage::verify(&db)?;
    meetings::snapshot(&db)?;
    db.commit().db()
}

/// Authenticate identities before this entry point. Empty and repeat deliveries are idempotent.
pub(super) fn receive(db: &mut Connection, packet: Packet) -> Result<Value> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .db()?;
    device::ensure(&tx, None)?;
    let mut known = journal::actions(&tx)?;
    let incoming = packet.unseen(&known)?;
    packet.attachments(&tx)?;
    let received = incoming.len();
    let mut points = BTreeSet::new();
    let positions = packet.positions();
    let origins = known
        .iter()
        .chain(&incoming)
        .map(|origin| (&origin.id, origin))
        .collect::<BTreeMap<_, _>>();
    let mut concurrent = known.iter().collect::<Vec<_>>();
    for change in &incoming {
        timeline::capture(&tx)?;
        concurrent.retain(|prior| {
            positions
                .get(&prior.id)
                .is_none_or(|i| *i > positions[&change.id])
        });
        // A single manifest can relay both sides of a conflict. Recheck the competing rows
        // locally for this proposal only, without treating later edits as concurrent.
        let local = concurrent.len();
        for id in packet.held.get(&change.id).into_iter().flatten() {
            concurrent.push(*origins.get(id).ok_or(super::BAD)?);
        }
        let candidate = decisions::check(&tx, change, &concurrent)?;
        concurrent.truncate(local);
        if !candidate.blocked {
            write(&tx, &candidate.edits)?;
            for row in &candidate.edits {
                if row.table == "reply"
                    && let Some(point) = row.after["point_id"].as_str()
                {
                    points.insert(point.to_owned());
                }
            }
        }
        journal::record(
            &tx,
            change,
            candidate.blocked.then_some(candidate.others.as_slice()),
        )?;
    }
    known.extend(incoming);
    for point in points {
        sequence(&tx, &point, &known)?;
    }
    let conflicts = journal::pending(&tx)?.len();
    commit(tx)?;
    Ok(json!({"received":received,"conflicts":conflicts}))
}

/// Recheck revision and pending identity in the same writer transaction as the decision.
pub(super) fn resolve(db: &mut Connection, id: &str, expected: i64, choice: Choice) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .db()?;
    if journal::head(&tx)? != expected {
        return Err("stale_revision");
    }
    let (change, mut resolves) = journal::pending(&tx)?
        .into_iter()
        .find(|(change, _)| change.id == id)
        .ok_or("stale_revision")?;
    device::ensure(&tx, None)?;
    timeline::capture(&tx)?;
    let (live, relay) = decisions::decide(&tx, &change, &resolves, choice)?;
    write(&tx, &live)?;
    resolves.push(change.id);
    let device = tx
        .query_row("SELECT id FROM temp.device_identity", [], |row| row.get(0))
        .db()?;
    let decision = Change {
        id: Uuid::new_v4().to_string(),
        device,
        action: "reconcile.resolve".into(),
        target: change.target,
        base: expected,
        rows: relay,
        resolves,
        alternative: (choice == Choice::Both).then(|| live[0].before.clone()),
    };
    journal::record(&tx, &decision, None)?;
    commit(tx)
}
