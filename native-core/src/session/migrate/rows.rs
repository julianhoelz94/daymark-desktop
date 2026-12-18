//! Canonical, keyed records shared by source normalization, differential review and offline readback.
use super::{INVALID, Result, Value, json};
use crate::DbResult;
use rusqlite::{Connection, params};
use std::collections::{BTreeMap, BTreeSet};

/// Portable user records. Session-specific notifications, identities and undo logs stay behind.
const TABLES: &[&str] = &[
    "topic",
    "meeting",
    "point",
    "reply",
    "task",
    "occurrence",
    "meeting_task",
    "resource",
    "task_resource",
    "resource_format",
    "meeting_resource",
    "note_resource",
    "agenda_template",
    "point_template",
    "point_origin",
    "meeting_series",
    "task_edge",
    "task_series",
    "occurrence_skip",
    "daily_hours",
    "focus_session",
    "meeting_done",
    "goal",
    "goal_task",
    "task_estimate",
    "recycle_policy",
    "inbox",
];
/// Full fields for each stable record ID.
pub(super) type Records = BTreeMap<String, Value>;
/// Separate content-addressed byte store, excluded from receipts.
pub(super) type Blobs = BTreeMap<String, Vec<u8>>;
/// All committed portable fields and referenced bytes.
#[derive(Default)]
pub(super) struct Graph {
    /// Canonical rows by table and primary key.
    pub rows: Records,
    /// Byte payloads by verified hash.
    pub blobs: Blobs,
    /// Preserve display order where legacy tables use rowid.
    pub order: Vec<String>,
}

/// Single and compound keys. Only canonical IDs and ISO days appear in trusted projections.
pub(super) fn key(table: &str, row: &Value) -> String {
    let parts: &[&str] = match table {
        "task_resource" => &["task_id", "resource_id"],
        "meeting_resource" | "note_resource" => &["meeting_id", "resource_id"],
        "goal_task" => &["goal_id", "task_id"],
        "resource_format" => &["resource_id"],
        "meeting_done" | "meeting_series" => &["meeting_id"],
        "task_edge" | "task_series" | "task_estimate" => &["task_id"],
        "point_origin" | "point_template" => &["point_id"],
        "occurrence_skip" => &["occurrence_id"],
        "daily_hours" => &["day"],
        _ => &["id"],
    };
    let mut name = table.to_owned();
    for col in parts {
        name.push('/');
        name.push_str(row[col].as_str().unwrap_or("1"));
    }
    name
}

/// Get column names exclusively from a schema checked by the native storage owner.
fn columns(db: &Connection, table: &str) -> Result<Vec<String>> {
    db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .db()?
        .query_map([table], |row| row.get(0))
        .db()?
        .collect::<rusqlite::Result<_>>()
        .db()
}

/// Read whole records in committed order, retaining every supported field.
fn capture(db: &Connection, table: &str, graph: &mut Graph) -> Result<()> {
    let fields = columns(db, table)?
        .iter()
        .map(|name| format!("'{name}',\"{name}\""))
        .collect::<Vec<_>>()
        .join(",");
    let mut query = db
        .prepare(&format!(
            "SELECT json_object({fields}) FROM {table} ORDER BY rowid"
        ))
        .db()?;
    let mut cursor = query.query([]).db()?;
    while let Some(row) = cursor.next().db()? {
        let mut item: Value =
            serde_json::from_str(&row.get::<_, String>(0).db()?).map_err(|_| INVALID)?;
        if table == "occurrence" {
            item["planned"] = json!([]);
        }
        graph.add(table, item);
    }
    Ok(())
}

/// Recycle entries are local recovery records. Omit their hidden descendants as well.
fn prune(db: &Connection, rows: &mut Records) -> Result<()> {
    let mut removed = BTreeSet::<String>::new();
    let mut stmt = db
        .prepare("SELECT id FROM recycle UNION SELECT id FROM task WHERE deleted=1")
        .db()?;
    for id in stmt.query_map([], |row| row.get(0)).db()? {
        removed.insert(id.db()?);
    }
    loop {
        let size = rows.len();
        rows.retain(|key, row| {
            // A capture belongs to the repository. Its origin may be in the recycle bin.
            if key.starts_with("inbox/") {
                return true;
            }
            let hidden = row.as_object().unwrap().iter().any(|(name, val)| {
                (name == "id" || name.ends_with("_id"))
                    && val.as_str().is_some_and(|id| removed.contains(id))
            });
            if hidden && let Some(id) = row["id"].as_str() {
                removed.insert(id.into());
            }
            !hidden
        });
        if size == rows.len() {
            break;
        }
    }
    Ok(())
}

/// Load a complete graph, including binary attachments. Plans are one field per occurrence.
pub(super) fn read(db: &Connection) -> Result<Graph> {
    let mut graph = Graph::default();
    let schema: i64 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .db()?;
    for table in TABLES {
        if *table == "inbox" && schema < 5 {
            continue;
        }
        capture(db, table, &mut graph)?;
    }
    let mut days = db
        .prepare("SELECT occurrence_id,day FROM planned_day ORDER BY day")
        .db()?;
    let mut cursor = days.query([]).db()?;
    while let Some(row) = cursor.next().db()? {
        let id = row.get::<_, String>(0).db()?;
        graph
            .rows
            .get_mut(&format!("occurrence/{id}"))
            .ok_or(INVALID)?["planned"]
            .as_array_mut()
            .ok_or(INVALID)?
            .push(json!(row.get::<_, String>(1).db()?));
    }
    prune(db, &mut graph.rows)?;
    let mut blobs=db.prepare("SELECT DISTINCT hash,bytes FROM resource_blob WHERE hash IN (SELECT hash FROM resource)").db()?;
    let mut cursor = blobs.query([]).db()?;
    while let Some(row) = cursor.next().db()? {
        graph.blobs.insert(row.get(0).db()?, row.get(1).db()?);
    }
    Ok(graph)
}

/// Insert a reviewed table, binding each field through a single JSON parameter.
fn write_table(db: &Connection, graph: &Graph, table: &str) -> Result<()> {
    let values = columns(db, table)?
        .iter()
        .map(|col| format!("json_extract(?1,'$.{col}')"))
        .collect::<Vec<_>>()
        .join(",");
    let mut insert = db
        .prepare(&format!("INSERT INTO {table} VALUES({values})"))
        .db()?;
    let prefix = format!("{table}/");
    for id in graph.order.iter().filter(|key| key.starts_with(&prefix)) {
        let Some(row) = graph.rows.get(id) else {
            continue;
        };
        if table == "resource" {
            let hash = row["hash"].as_str().ok_or(INVALID)?;
            let bytes = graph.blobs.get(hash).ok_or(INVALID)?;
            db.execute(
                "INSERT OR IGNORE INTO resource_blob VALUES(?1,?2,length(?2))",
                params![hash, bytes],
            )
            .db()?;
        }
        insert
            .execute([row.to_string()])
            .map_err(|_| "migration_conflict")?;
        if let Some(days) = row["planned"].as_array() {
            for day in days {
                db.execute(
                    "INSERT INTO planned_day VALUES(?,?)",
                    params![row["id"].as_str(), day.as_str()],
                )
                .db()?;
            }
        }
    }
    Ok(())
}

impl Graph {
    /// Avoid silent replacement if the same source identity occurs twice.
    pub(super) fn add(&mut self, table: &str, row: Value) -> bool {
        let id = key(table, &row);
        if self.rows.contains_key(&id) {
            return false;
        }
        self.order.push(id.clone());
        self.rows.insert(id, row);
        true
    }

    /// Write only into an empty repository inside the caller's transaction.
    pub(super) fn write(&self, db: &Connection) -> Result<()> {
        for table in TABLES {
            write_table(db, self, table)?;
        }
        Ok(())
    }
}

/// Count every entity and resolve topic ownership through exact parent IDs only.
pub(super) fn totals(graph: &Graph) -> (Value, Value) {
    let mut owners = BTreeMap::<&str, &str>::new();
    for row in graph.rows.values() {
        if let (Some(id), Some(topic)) = (row["id"].as_str(), row["topic_id"].as_str()) {
            owners.insert(id, topic);
        }
    }
    for parent in ["meeting_id", "point_id", "task_id", "occurrence_id"] {
        for row in graph.rows.values() {
            if let (Some(id), Some(topic)) = (
                row["id"].as_str(),
                row[parent].as_str().and_then(|id| owners.get(id)),
            ) {
                owners.insert(id, *topic);
            }
        }
    }
    let mut counts = BTreeMap::<&str, usize>::new();
    let mut topics = BTreeMap::<&str, BTreeMap<&str, usize>>::new();
    for (key, row) in &graph.rows {
        let table = key.split('/').next().unwrap();
        let topic = [
            "id",
            "meeting_id",
            "task_id",
            "point_id",
            "resource_id",
            "occurrence_id",
        ]
        .into_iter()
        .filter_map(|field| row[field].as_str())
        .find_map(|id| owners.get(id));
        let prose = row["note"]
            .as_str()
            .is_some_and(super::inventory::text)
            .then_some("prose");
        for name in std::iter::once(table).chain(prose) {
            *counts.entry(name).or_default() += 1;
            if let Some(topic) = topic {
                *topics.entry(topic).or_default().entry(name).or_default() += 1;
            }
        }
    }
    (json!(counts), json!(topics))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage;
    use uuid::Uuid;

    /// A capture is independent from removed origins and must survive a disconnected import.
    #[test]
    fn migrate_pending_and_filed_inbox_with_removed_origins() {
        let mut source = Connection::open_in_memory().unwrap();
        storage::initialize_v4(&mut source).unwrap();
        let before = read(&source).unwrap();
        storage::upgrade(&mut source).unwrap();
        assert_eq!(read(&source).unwrap().rows, before.rows);
        let topic = Uuid::new_v4().to_string();
        let task = Uuid::new_v4().to_string();
        source
            .execute("INSERT INTO topic(id,title) VALUES(?,'Studio')", [&topic])
            .unwrap();
        source
            .execute(
                "INSERT INTO task(id,topic_id,title,deleted) VALUES(?,?,'Old',1)",
                (&task, &topic),
            )
            .unwrap();
        source
            .execute(
                "INSERT INTO occurrence(id,task_id) VALUES(?,?)",
                (Uuid::new_v4().to_string(), &task),
            )
            .unwrap();
        source.execute("INSERT INTO inbox VALUES(?,'Pending',23,'task',?,NULL,NULL),(?,'Filed',17,NULL,NULL,'task',?)",
            (Uuid::new_v4().to_string(),&task,Uuid::new_v4().to_string(),&task)).unwrap();
        let graph = read(&source).unwrap();
        let (totals, by_topic) = totals(&graph);
        assert_eq!(totals["inbox"], 2);
        assert!(by_topic[&topic]["inbox"].is_null());
        assert!(totals["task"].is_null());
        let mut dest = Connection::open_in_memory().unwrap();
        storage::initialize_v4(&mut dest).unwrap();
        storage::upgrade(&mut dest).unwrap();
        let tx = dest.transaction().unwrap();
        graph.write(&tx).unwrap();
        tx.commit().unwrap();
        storage::verify(&dest).unwrap();
        assert_eq!(read(&dest).unwrap().rows, graph.rows);
    }
}
