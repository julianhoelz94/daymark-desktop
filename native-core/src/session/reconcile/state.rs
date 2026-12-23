//! Device-local status excludes credentials, provider destinations and attachment bytes.
use super::{decisions, journal, profile::Profile};
use crate::{DbResult, Result, storage::Owner};
use serde_json::{Value, json};
use std::path::Path;

/// Summarize the durable queue, disconnect state and pending choices for one window.
///
/// # Errors
/// Returns a stable diagnostic on identity mismatch, schema or storage failure.
pub fn status(owner: &mut Owner, root: &Path) -> Result<Value> {
    if owner.schema_version() != crate::storage::LATEST as u32 {
        return Err(super::IDENTITY);
    }
    let profile = Profile::load(owner, root)?;
    let (repo, history) = owner.identity();
    let mut report = json!({"repositoryId":repo,"historyId":history,
        "provider":profile.enabled.then_some(&profile.method),"error":profile.error,
        "confirmed":profile.time,"download":if profile.enabled{json!(profile.download)}else{json!(profile.download.unwrap_or(0))}});
    let db = owner.connection(false)?;
    report["revision"] = json!(journal::head(db)?);
    let known = journal::ids(db)?;
    let pending = known
        .iter()
        .filter(|id| !profile.confirmed.contains(*id))
        .count();
    report["upload"] = json!(if profile.method.is_empty() {
        0
    } else {
        pending
    });
    let observed = known
        .iter()
        .filter(|id| profile.observed.contains(*id))
        .count();
    if profile.confirmed.len() > known.len().saturating_sub(pending)
        || observed != profile.observed.len()
    {
        report["error"] = json!("sync_missing_base");
    }
    let devices = db
        .prepare("SELECT DISTINCT device_id FROM timeline_event ORDER BY device_id")
        .db()?
        .query_map([], |r| r.get::<_, String>(0))
        .db()?
        .collect::<rusqlite::Result<Vec<_>>>()
        .db()?;
    report["devices"] = json!(devices);
    let recent=db.prepare("SELECT mutation_id,request->>'$.proposal.target',request->>'$.proposal.action'
        FROM mutation_receipt WHERE request->>'kind'='reconcile.v1' AND result->>'blocked' IS NULL
        AND request->>'$.proposal.action'<>'reconcile.resolve' ORDER BY result_revision DESC LIMIT 8").db()?
        .query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"target":r.get::<_,String>(1)?,"action":r.get::<_,String>(2)?}))).db()?
        .collect::<rusqlite::Result<Vec<_>>>().db()?;
    report["received"] = json!(recent);
    let tx = db.transaction().db()?;
    report["conflicts"] = Value::Array(decisions::compare(&tx)?);
    Ok(report)
}
