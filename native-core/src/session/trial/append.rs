//! Apply a complete generated graph to the private copy in one transaction.

use super::generate::{Graph, VERSION};
use crate::{DbResult, Result};
use rusqlite::{Transaction, params};
use sha2::{Digest, Sha256};

/// Preserve both labels when the generated name already exists, including archived topics.
/// The same comparison applies as for ordinary topics. No label reaches the generator.
fn topic(tx: &Transaction<'_>, id: &str, title: &str, color: &str) -> Result<()> {
    let mut name = title.to_owned();
    let mut number = 1;
    loop {
        match crate::meetings::topics::unique(tx, &name, "") {
            Ok(()) => break,
            Err("duplicate_topic") => {
                number += 1;
                name = format!("{title} ({number})");
            }
            Err(error) => return Err(error),
        }
    }
    tx.execute(
        "INSERT INTO topic(id,title,color,position)
         SELECT ?1,?2,?3,coalesce(max(position),0)+1 FROM topic",
        params![id, name, color],
    )
    .db()?;
    Ok(())
}

/// Attach a small generated text resource without a filesystem or clipboard read.
fn resource(tx: &Transaction<'_>, graph: &Graph) -> Result<()> {
    let bytes = graph.notes.as_bytes();
    let hash = format!("{:x}", Sha256::digest(bytes));
    tx.execute(
        "INSERT INTO resource_blob(hash,bytes,length) VALUES(?1,?2,length(?2))
         ON CONFLICT(hash) DO NOTHING",
        params![hash, bytes],
    )
    .db()?;
    tx.execute(
        "INSERT INTO resource(id,topic_id,title,hash) VALUES(?,?,?,?)",
        params![
            graph.id("resource"),
            graph.id("studio"),
            graph.meeting,
            hash
        ],
    )
    .db()?;
    tx.execute(
        "INSERT INTO task_resource(task_id,resource_id) VALUES(?,?)",
        [graph.id("action"), graph.id("resource")],
    )
    .db()?;
    Ok(())
}

/// Create both new tasks and their separate occurrence identities.
fn tasks(tx: &Transaction<'_>, graph: &Graph) -> Result<()> {
    tx.execute(
        "INSERT INTO task(id,topic_id,title) VALUES(?,?,?),(?,?,?)",
        params![
            graph.id("action"),
            graph.id("studio"),
            graph.action,
            graph.id("reference"),
            graph.id("garden"),
            graph.reference
        ],
    )
    .db()?;
    tx.execute(
        "INSERT INTO occurrence(id,task_id,due_day) VALUES(?,?,?),(?,?,NULL)",
        params![
            graph.id("planned"),
            graph.id("action"),
            graph.due,
            graph.id("unscheduled"),
            graph.id("reference")
        ],
    )
    .db()?;
    tx.execute(
        "INSERT INTO planned_day(occurrence_id,day) VALUES(?,?)",
        params![graph.id("planned"), graph.plan],
    )
    .db()?;
    resource(tx, graph)
}

/// Save a meeting, two points, one answer, a reply action and a cross-topic reference.
fn meeting(tx: &Transaction<'_>, graph: &Graph) -> Result<()> {
    tx.execute(
        "INSERT INTO meeting(id,topic_id,title,day,note) VALUES(?,?,?,?,?)",
        params![
            graph.id("meeting"),
            graph.id("studio"),
            graph.meeting,
            graph.anchor,
            graph.notes
        ],
    )
    .db()?;
    tx.execute(
        "INSERT INTO point(id,meeting_id,text,position) VALUES(?1,?2,?3,1),(?4,?2,?5,2)",
        params![
            graph.id("answered"),
            graph.id("meeting"),
            graph.question,
            graph.id("pending"),
            graph.pending
        ],
    )
    .db()?;
    tx.execute(
        "INSERT INTO reply(id,point_id,text) VALUES(?,?,?)",
        params![graph.id("reply"), graph.id("answered"), graph.reply],
    )
    .db()?;
    tx.execute(
        "INSERT INTO meeting_task(id,kind,meeting_id,point_id,reply_id,task_id)
         VALUES(?1,'action',?2,?3,?4,?5),(?6,'agenda',?2,?7,NULL,?8)",
        params![
            graph.id("origin"),
            graph.id("meeting"),
            graph.id("answered"),
            graph.id("reply"),
            graph.id("action"),
            graph.id("agenda"),
            graph.id("pending"),
            graph.id("reference")
        ],
    )
    .db()?;
    Ok(())
}

/// Insert the exact graph in the caller's protected trial transaction.
pub(in crate::session) fn records(tx: &Transaction<'_>, graph: &Graph) -> Result<()> {
    topic(tx, &graph.id("studio"), &graph.topics[0], "#24766C")?;
    topic(tx, &graph.id("garden"), &graph.topics[1], "#904E32")?;
    tasks(tx, graph)?;
    meeting(tx, graph)
}

/// Publish one activity and batch marker in the same commit as the generated work.
pub(super) fn append(tx: &Transaction<'_>, graph: &Graph, batch: &str) -> Result<()> {
    records(tx, graph)?;
    let change = graph.id("change");
    tx.execute(
        "INSERT INTO change_record(change_id,history_id,operation,affected_id,base_revision)
         SELECT ?,history_id,'trial',?,head_revision FROM repository",
        params![change, batch],
    )
    .db()?;
    tx.execute(
        "INSERT INTO revision(revision,change_id) SELECT head_revision+1,? FROM repository",
        [change],
    )
    .db()?;
    tx.execute("UPDATE repository SET head_revision=head_revision+1", [])
        .db()?;
    tx.execute(
        "INSERT INTO trial_batch(batch_id,seed,anchor,generator,initial_revision)
         SELECT ?,?,?,?,head_revision FROM repository",
        params![batch, graph.seed, graph.anchor, VERSION],
    )
    .db()?;
    Ok(())
}
