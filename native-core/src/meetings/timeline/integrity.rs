//! Commit a small integrity witness alongside each reversible group in the same transaction.
//! This protects against missing or damaged history, not deliberate rewriting of both witnesses.

use crate::{DbResult, Result};
use rusqlite::{Connection, Transaction};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Read the exact stored row images in sequence. Length framing keeps all row boundaries explicit.
fn stamp(db: &Connection, revision: i64) -> Result<Option<Value>> {
    let mut statement = db
        .prepare(
            "SELECT seq,json_array(entity,previous,latest,meeting_id,occurrence_id)
        FROM timeline_delta WHERE revision=? ORDER BY seq",
        )
        .db()?;
    let mut rows = statement.query([revision]).db()?;
    let mut digest = Sha256::new().chain_update(revision.to_be_bytes());
    let mut count = 0i64;
    while let Some(row) = rows.next().db()? {
        count += 1;
        if row.get::<_, i64>(0).db()? != count {
            return Ok(None);
        }
        let bytes = row
            .get_ref(1)
            .db()?
            .as_str()
            .map_err(|_| "history_gap")?
            .as_bytes();
        digest.update((bytes.len() as u64).to_be_bytes());
        digest.update(bytes);
    }
    Ok((count > 0).then(|| json!({"count":count,"sha256":format!("{:x}",digest.finalize())})))
}

/// Capture only the current head. Notification claims and deferred proposals have no reversible rows.
pub(crate) fn current(db: &Transaction<'_>) -> Result<Option<Value>> {
    let revision: i64 = db
        .query_row("SELECT head_revision FROM repository", [], |row| row.get(0))
        .db()?;
    stamp(db, revision)
}

/// A fixture has no renderer mutation ID. Its native change ID owns a marker-only receipt.
pub(crate) fn fixture(db: &Transaction<'_>) -> Result<()> {
    let group = current(db)?.ok_or("history_gap")?;
    db.execute(
        "INSERT INTO mutation_receipt(mutation_id,request,result_revision,result)
        SELECT change_id,json_object('kind','fixture.v1','mutationId',change_id,
            'timelineGroupV1',json(?)),head_revision,
            json_object('repositoryId',repository_id,'revision',head_revision)
        FROM repository JOIN revision ON revision=head_revision",
        [group.to_string()],
    )
    .db()?;
    Ok(())
}

/// Keep the exact inbound proposal intact. Bind its locally applied rows, including cascades.
pub(super) fn received(db: &Transaction<'_>) -> Result<()> {
    if let Some(group) = current(db)? {
        let n=db.execute(
            "UPDATE mutation_receipt SET request=json_set(request,'$.timelineGroupV1',json(?))
            WHERE mutation_id=(SELECT change_id FROM revision JOIN repository ON revision=head_revision)
            AND request->>'kind'='reconcile.v1'",
            [group.to_string()]
        ).db()?;
        if n != 1 {
            return Err("history_gap");
        }
    }
    Ok(())
}

/// A new marker must match exactly. Older ordinary receipts can still provide a stable projection.
fn complete(db: &Connection, revision: i64, marker: Option<String>, legacy: bool) -> Result<bool> {
    let Some(actual) = stamp(db, revision)? else {
        return Ok(false);
    };
    Ok(match marker {
        Some(json) => serde_json::from_str::<Value>(&json).ok().as_ref() == Some(&actual),
        None => legacy,
    })
}

/// Untrusted boundaries and older commands that need an additional projection check.
#[derive(Default)]
pub(crate) struct History {
    /// At most 101 descending boundaries for the diagnostic.
    pub gaps: Vec<i64>,
    /// Older v4 writes lack a row digest but include a full historical projection.
    pub legacy: std::collections::BTreeSet<i64>,
}

/// Return the latest gaps first. No-op receipts at the same head cannot stand in for the writer.
/// Detached copies can retain older events without a surviving independent receipt.
pub(crate) fn history(db: &Connection) -> Result<History> {
    let mut statement = db
        .prepare(
            "WITH receipts AS (
            SELECT result_revision AS revision,count(*) AS n,
                max(request->'$.timelineGroupV1') AS marker,
                max(CASE WHEN json_type(request,'$.timelineGroupV1') IS NULL
                    THEN json_type(result,'$.workflows.taskflow')='object' ELSE 0 END) AS legacy
            FROM mutation_receipt
            WHERE request->>'expectedRevision'=result_revision-1
               OR request->>'kind' IN ('reconcile.v1','fixture.v1')
            GROUP BY result_revision
        )
        SELECT r.revision,e.recorded_ms IS NOT NULL AND coalesce(n,0)=1,marker,coalesce(legacy,0)
        FROM revision r LEFT JOIN timeline_event e USING(revision)
        LEFT JOIN receipts USING(revision) WHERE r.revision>0 ORDER BY r.revision DESC",
        )
        .db()?;
    let mut rows = statement.query([]).db()?;
    let mut history = History::default();
    while let Some(row) = rows.next().db()? {
        let revision = row.get(0).db()?;
        let legacy = row.get(3).db()?;
        if !row.get::<_, bool>(1).db()? || !complete(db, revision, row.get(2).db()?, legacy)? {
            history.gaps.push(revision);
            if history.gaps.len() > 100 {
                break;
            }
        } else if legacy {
            history.legacy.insert(revision);
        }
    }
    Ok(history)
}
