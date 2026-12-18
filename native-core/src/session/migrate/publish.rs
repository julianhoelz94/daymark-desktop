//! New-file transaction, private safety copies and offline readback before publication.
use super::{INVALID, Result, Review, Value, json, rows, source};
use crate::{
    DbResult, recovery,
    storage::{self, Owner},
};
use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;
use uuid::Uuid;

/// Read an immutable first-revision receipt, independent of subsequent pilot edits.
pub(super) fn receipt(db: &Connection) -> Result<Value> {
    let value:Option<String>=db.query_row("SELECT result FROM mutation_receipt WHERE result_revision=1 AND json_extract(request,'$.kind')='generatedImport' AND json_extract(request,'$.version')=1",[],|row|row.get(0)).optional().db()?;
    serde_json::from_str(&value.ok_or("migration_baseline")?).map_err(|_| "migration_baseline")
}

/// Commit one creation revision with the approved records, mapping and final decisions.
fn write(path: &Path, graph: &rows::Graph, report: &Value) -> Result<()> {
    let mut candidate = Owner::create(path)?;
    let repository = candidate.identity().0.to_owned();
    let tx = candidate.connection(true)?.transaction().db()?;
    let mutation = Uuid::new_v4().to_string();
    let request = json!({"kind":"generatedImport","version":1,"mutationId":mutation});
    let result =
        json!({"repositoryId":repository,"revision":1,"baseline":graph.rows,"report":report});
    tx.execute("INSERT INTO change_record SELECT ?1,history_id,'generatedImport',repository_id,0 FROM repository",[&mutation]).db()?;
    tx.execute("INSERT INTO revision VALUES(1,?)", [&mutation])
        .db()?;
    tx.execute("UPDATE repository SET head_revision=1", [])
        .db()?;
    tx.execute(
        "INSERT INTO mutation_receipt VALUES(?,?,1,?)",
        params![mutation, request.to_string(), result.to_string()],
    )
    .db()?;
    graph.write(&tx)?;
    tx.commit().map_err(|_| "migration_conflict")
}

/// Require exact equality after release of the original connection and a fresh read-only open.
fn verify(path: &Path, expected: &rows::Graph, report: &Value) -> Result<()> {
    let mut candidate = Owner::preview(path)?;
    let db = candidate.connection(false)?;
    crate::meetings::execute(db, json!({"version":1,"kind":"read"}))?;
    let actual = rows::read(db)?;
    let receipt = receipt(db)?;
    if actual.rows != expected.rows
        || receipt["report"] != *report
        || receipt["baseline"] != json!(expected.rows)
    {
        return Err(INVALID);
    }
    Ok(())
}

/// Reject occupied targets and any output in the selected tree.
fn folder(target: &Path, root: &Path) -> Result<std::path::PathBuf> {
    storage::check_destination(target)?;
    if target.try_exists().map_err(|_| source::UNSAFE)? {
        return Err("already_exists");
    }
    let folder = target
        .parent()
        .ok_or(source::UNSAFE)?
        .canonicalize()
        .map_err(|_| source::UNSAFE)?;
    if folder.starts_with(root) {
        return Err(source::UNSAFE);
    }
    Ok(folder)
}

/// Verify complete originals in a fresh sibling directory before final publication.
fn protect(db: &mut Connection, folder: &Path, files: &source::Tree) -> Result<tempfile::TempDir> {
    let safety = tempfile::Builder::new()
        .prefix("Daymark originals ")
        .tempdir_in(folder)
        .map_err(|_| "storage_error")?;
    recovery::snapshot(db, &safety.path().join("pilot.daymark-backup"))?;
    source::protect(files, &safety.path().join("source"))?;
    Ok(safety)
}

/// Publish without replacing a path, even if a competing process creates it after approval.
pub(super) fn save(
    review: Review,
    db: &mut Connection,
    target: &Path,
    decisions: super::inventory::Names,
) -> Result<Value> {
    let parent = folder(target, &review.root)?;
    let tree = review.check(db)?;
    let stage = tempfile::tempdir_in(&parent).map_err(|_| "storage_error")?;
    let candidate = stage.path().join("candidate.daymark");
    let safety = if review.compare.is_some() {
        Some(protect(db, &parent, &tree)?)
    } else {
        None
    };
    let mut report = review.summary();
    report.as_object_mut().unwrap().remove("token");
    report["decisions"] = json!(decisions);
    if let Some(dir) = &safety {
        report["originals"] = json!(super::super::name(dir.path()));
    }
    let graph = match review.compare {
        Some(comparison) => comparison.resolve(review.inventory.graph, decisions)?,
        None if decisions.is_empty() => review.inventory.graph,
        _ => return Err(INVALID),
    };
    report["verifiedRows"] = json!(graph.rows.len());
    report["verifiedCounts"] = rows::totals(&graph).0;
    write(&candidate, &graph, &report)?;
    verify(&candidate, &graph, &report)?;
    super::unchanged(db, &review.pilot, &review.root, &review.digest)?;
    if folder(target, &review.root)? != parent {
        return Err(source::UNSAFE);
    }
    if let Some(dir) = safety {
        let _ = dir.keep();
    }
    std::fs::hard_link(candidate, target).map_err(|_| "storage_error")?;
    Ok(report)
}
