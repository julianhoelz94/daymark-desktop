//! One local profile owns the verified pre-batch image and the digest of its generated rows.

use super::super::trial::{
    append,
    generate::{Graph, VERSION, generate},
};
use super::{BAD, prune};
use crate::{DbResult, Result, meetings::timeline, recovery, storage};
use rusqlite::{Connection, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use uuid::Uuid;

/// A durable approval bound to a pre-batch snapshot and exact journal. No imported paths.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Pin {
    /// Verified original backup token.
    token: String,
    /// Fingerprint of the committed fixture insertion rows.
    digest: String,
    /// Revision containing those rows in this local lineage.
    revision: i64,
}

impl Pin {
    /// Pin outside the rotating schedule. Publish before SQLite commit so a crash cannot lose rollback.
    fn persist(&self, folder: &Path, id: &str) -> Result<()> {
        let mut file = NamedTempFile::new_in(folder).map_err(|_| "backup_failed")?;
        serde_json::to_writer(&mut file, self).map_err(|_| "backup_failed")?;
        file.as_file().sync_all().map_err(|_| "backup_failed")?;
        file.persist_noclobber(folder.join(format!("{id}.json")))
            .map_err(|_| "backup_failed")?;
        Ok(())
    }

    /// Require locally recorded provenance and a committed batch. A backup alone is not consent.
    pub(super) fn load(db: &Connection, folder: &Path, id: &str) -> Result<Self> {
        if !storage::valid_id(id) {
            return Err(BAD);
        }
        let file =
            std::fs::File::open(folder.join(format!("{id}.json"))).map_err(|_| "pin_missing")?;
        let pin: Self = serde_json::from_reader(file).map_err(|_| "pin_missing")?;
        let matches: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM change_record c JOIN revision r USING(change_id)
            WHERE c.operation='fixture.add' AND c.affected_id=?1 AND r.revision=?2)",
                params![id, pin.revision],
                |r| r.get(0),
            )
            .db()?;
        if !matches {
            return Err("pin_missing");
        }
        Ok(pin)
    }

    /// Use the exact verified original even after later edits.
    pub(super) fn snapshot(self, folder: &Path, id: &str) -> recovery::point::Source {
        recovery::point::Source::Snapshot(path(folder, id), self.token)
    }
}

/// No path component is supplied by the renderer. The ID is always generated or validated.
fn path(folder: &Path, id: &str) -> PathBuf {
    folder.join(format!("{id}.daymark-backup"))
}

/// A pin remains available across process restarts and schedule rotations.
pub(super) fn protect(
    db: &mut Connection,
    folder: &Path,
    id: &str,
    expected: &str,
) -> Result<String> {
    std::fs::create_dir_all(folder).map_err(|_| "backup_failed")?;
    let path = path(folder, id);
    let backup = recovery::snapshot(db, &path)?;
    let token = backup["token"].as_str().ok_or("backup_failed")?;
    recovery::point::confirm_pin(&path, token, expected)?;
    Ok(token.into())
}

/// List durable batch identities, including removed batches whose safety copies still exist.
pub(super) fn list(db: &Connection, folder: &Path) -> Result<Value> {
    let mut statement=db.prepare("SELECT c.affected_id,r.revision,
        EXISTS(SELECT 1 FROM change_record d WHERE d.affected_id=c.affected_id AND d.operation='fixture.remove')
        FROM change_record c JOIN revision r USING(change_id) WHERE c.operation='fixture.add'
        ORDER BY r.revision DESC").db()?;
    let rows=statement.query_map([],|r|{
        let id:String=r.get(0)?;
        Ok(json!({"batch":id,"revision":r.get::<_,i64>(1)?,"removed":r.get::<_,bool>(2)?,
            "local":storage::valid_id(&id) && folder.join(format!("{id}.json")).is_file() && path(folder,&id).is_file()}))
    }).db()?.collect::<rusqlite::Result<Vec<_>>>().db()?;
    Ok(Value::Array(rows))
}

/// A proposal owns either the frozen synthetic graph or a reviewed deletion plan.
pub(super) enum Edit {
    /// A unique ID is assigned to every new proposal.
    Add(Box<Graph>),
    /// Removal never regenerates the proposed rows.
    Remove(Pin),
}

/// One approval is valid only for the exact rows, delivery state and decision shown.
pub(super) struct Batch {
    /// Affected stable batch identifier.
    id: String,
    /// The original decision including frozen generated data.
    edit: Edit,
    /// Exact preview also compared after acquiring a reserved writer lock.
    pub report: Value,
}

impl Batch {
    /// Generate without looking at the repository, clipboard, disk or network.
    pub(super) fn fresh(anchor: String) -> Result<Self> {
        let graph = generate(Uuid::new_v4().simple().to_string(), anchor, VERSION)?;
        let id = Uuid::new_v4().to_string();
        let report = json!({"batch":id,"seed":graph.seed,"anchor":graph.anchor,"counts":{
            "topic":2,"meeting":1,"point":2,"reply":1,"task":2,"occurrence":2,
            "planned_day":1,"meeting_task":2,"resource":1,"task_resource":1}});
        Ok(Self {
            id,
            report,
            edit: Edit::Add(Box::new(graph)),
        })
    }

    /// Preview only unchanged records by exercising the real transaction then rolling it back.
    pub(super) fn removal(db: &mut Connection, folder: &Path, id: String) -> Result<Self> {
        let pin = Pin::load(db, folder, &id)?;
        let backup = path(folder, &id);
        let info = recovery::preview(&backup)?;
        if info["token"] != pin.token {
            return Err("source_changed");
        }
        let tx = db.transaction().db()?;
        timeline::capture(&tx)?;
        let report = prune::apply(&tx, pin.revision, &pin.digest)?;
        tx.rollback().db()?;
        Ok(Self {
            id,
            report,
            edit: Edit::Remove(pin),
        })
    }

    /// Attach an ordinary change and before/after journal to the same commit, including for peers.
    fn log(&self, tx: &Transaction<'_>, action: &str) -> Result<i64> {
        let change = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO change_record(change_id,history_id,operation,affected_id,base_revision)
            SELECT ?,history_id,?,?,head_revision FROM repository",
            params![change, action, self.id],
        )
        .db()?;
        tx.execute(
            "INSERT INTO revision(revision,change_id) SELECT head_revision+1,? FROM repository",
            [change],
        )
        .db()?;
        tx.execute("UPDATE repository SET head_revision=head_revision+1", [])
            .db()?;
        timeline::record(tx, &json!({"kind":action}), &self.id)?;
        timeline::integrity::fixture(tx)?;
        tx.query_row("SELECT head_revision FROM repository", [], |r| r.get(0))
            .db()
    }

    /// Reopen a protected image first. Stale input or an unexpected relationship aborts the group.
    pub(super) fn commit(
        self,
        db: &mut Connection,
        folder: &Path,
        expected: &str,
    ) -> Result<Value> {
        let backup = match self.edit {
            Edit::Add(_) => self.id.clone(),
            Edit::Remove(_) => Uuid::new_v4().to_string(),
        };
        let token = protect(db, folder, &backup, expected)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .db()?;
        if recovery::trial_token(&tx)? != expected {
            return Err("target_changed");
        }
        timeline::capture(&tx)?;
        let revision = match &self.edit {
            Edit::Add(graph) => {
                append::records(&tx, graph)?;
                let revision = self.log(&tx, "fixture.add")?;
                let digest = prune::digest(&tx, revision)?;
                Pin {
                    token,
                    digest,
                    revision,
                }
                .persist(folder, &self.id)?;
                revision
            }
            Edit::Remove(pin) => {
                let update = prune::apply(&tx, pin.revision, &pin.digest)?;
                if update != self.report || update["removed"] == 0 {
                    return Err("target_changed");
                }
                self.log(&tx, "fixture.remove")?
            }
        };
        storage::verify(&tx)?;
        crate::meetings::snapshot(&tx)?;
        tx.commit().db()?;
        Ok(json!({"batch":self.id,"revision":revision}))
    }
}
