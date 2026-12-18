//! Topic library and paperclip links. Bytes never travel in snapshots, history or receipts.
mod content;
mod library;
mod url;

use super::{
    records::{new_id, require_topic},
    request::{id, text},
};
use crate::{DbResult, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
pub(super) use library::view;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::{Value, json};

/// Keep confidential input out of all validation errors.
const INVALID: &str = "invalid_request";
/// Do not disclose whether a stale reference was moved, removed or archived.
const MISSING: &str = "out_of_scope";

/// Keep unknown properties, including original paths and caller-supplied digests, out of receipts.
fn fields(value: &Value, known: &[&str]) -> Result<()> {
    if value
        .as_object()
        .is_none_or(|o| o.keys().any(|key| !known.contains(&key.as_str())))
    {
        return Err(INVALID);
    }
    Ok(())
}

/// Titles are display metadata. No normalization ever reaches payload bytes.
fn title(value: &Value) -> Result<&str> {
    let name = text(value)?;
    if name.chars().count() > 255 || name.chars().any(char::is_control) {
        return Err(INVALID);
    }
    Ok(name)
}

/// Validate and redact the edit before receipt lookup. An incoming hash cannot stand in for bytes.
pub(super) fn receipt(edit: &Value) -> Result<Value> {
    let mut redacted = edit.clone();
    match edit["kind"].as_str() {
        Some("add") => {
            fields(edit, &["kind", "topicId", "target", "items"])?;
            id(&edit["topicId"])?;
            if let Some(target) = edit.get("target") {
                library::target(target)?;
            }
            let items = redacted["items"].as_array_mut().ok_or(INVALID)?;
            if !(1..=16).contains(&items.len()) {
                return Err(INVALID);
            }
            let mut remaining = content::MAX;
            for item in items {
                let bytes = content::decode(item, remaining)?;
                remaining -= bytes.len();
                item["title"] = json!(title(&item["title"])?);
                item["payload"] = json!(content::hash(&bytes));
            }
        }
        Some("rename") => {
            fields(edit, &["kind", "resourceId", "title"])?;
            id(&edit["resourceId"])?;
            redacted["title"] = json!(title(&edit["title"])?);
        }
        Some("link" | "unlink") => {
            fields(edit, &["kind", "resourceId", "target"])?;
            id(&edit["resourceId"])?;
            library::target(&edit["target"])?;
        }
        _ => return Err(INVALID),
    }
    Ok(redacted)
}

/// Add a new logical entry even for duplicate content. One physical payload satisfies all copies.
fn insert(db: &Transaction<'_>, topic: &str, item: &Value) -> Result<String> {
    let bytes = content::decode(item, content::MAX)?;
    let hash = content::hash(&bytes);
    db.execute(
        "INSERT INTO resource_blob(hash,bytes,length) VALUES(?1,?2,length(?2))
        ON CONFLICT(hash) DO NOTHING",
        params![hash, bytes],
    )
    .db()?;
    let resource = new_id();
    db.execute(
        "INSERT INTO resource(id,topic_id,title,hash) VALUES(?,?,?,?)",
        params![resource, topic, title(&item["title"])?, hash],
    )
    .db()?;
    db.execute(
        "INSERT INTO resource_format(resource_id,kind,mime,filename) VALUES(?,?,?,?)",
        params![
            resource,
            item["kind"].as_str(),
            item["mime"].as_str(),
            item["filename"].as_str()
        ],
    )
    .db()?;
    Ok(resource)
}

/// A paste into an attachment picker stores the entry and its first association atomically.
fn add(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    let topic = id(&edit["topicId"])?;
    require_topic(db, topic)?;
    let mut first = None;
    for item in edit["items"].as_array().ok_or(INVALID)? {
        let resource = insert(db, topic, item)?;
        if let Some(target) = edit.get("target") {
            library::associate(db, target, &resource, true)?;
        }
        first.get_or_insert(resource);
    }
    Ok(first)
}

/// All edits passed the receipt validation and still require an active local owner.
pub(super) fn apply(db: &Transaction<'_>, edit: &Value) -> Result<Option<String>> {
    if edit["kind"] == "add" {
        return add(db, edit);
    }
    let resource = id(&edit["resourceId"])?;
    let topic: String = db
        .query_row(
            "SELECT topic_id FROM resource WHERE id=?",
            [resource],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(MISSING)?;
    require_topic(db, &topic)?;
    let count = if edit["kind"] == "rename" {
        db.execute(
            "UPDATE resource SET title=?1 WHERE id=?2 AND title<>?1",
            [title(&edit["title"])?, resource],
        )
        .db()?
    } else {
        library::associate(db, &edit["target"], resource, edit["kind"] == "link")?
    };
    Ok((count != 0).then(|| resource.into()))
}

/// Read exactly one bounded, verified payload. External navigation rechecks the stored kind and URL.
pub(crate) fn read(db: &Connection, command: &Value, bookmark: bool) -> Result<Value> {
    fields(command, &["resourceId", "hash"])?;
    let resource = id(&command["resourceId"])?;
    let hash = command["hash"].as_str().ok_or(INVALID)?;
    let bytes: Vec<u8> = db
        .query_row(
            "SELECT b.bytes FROM resource r
        JOIN resource_blob b ON b.hash=r.hash
        LEFT JOIN resource_format f ON f.resource_id=r.id
        WHERE r.id=? AND b.hash=? AND length(b.bytes) BETWEEN 1 AND ?
        AND (?=0 OR (f.kind='bookmark' AND f.mime='text/uri-list'))",
            params![resource, hash, content::MAX as i64, bookmark],
            |row| row.get(0),
        )
        .optional()
        .db()?
        .ok_or(MISSING)?;
    if content::hash(&bytes) != hash {
        return Err("storage_error");
    }
    if bookmark {
        return Ok(json!({"url":url::verified(&bytes)?}));
    }
    Ok(json!({"payload":STANDARD.encode(bytes)}))
}

#[test]
fn content_access_rechecks_identity_bytes_and_bookmark_format() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE resource_blob(hash TEXT PRIMARY KEY,bytes BLOB,length INTEGER);
    CREATE TABLE resource(id TEXT PRIMARY KEY,topic_id TEXT,title TEXT,hash TEXT);
    CREATE TABLE resource_format(resource_id TEXT PRIMARY KEY,kind TEXT,mime TEXT,filename TEXT);",
    )
    .unwrap();
    let tx = db.transaction().unwrap();
    let address = "https://example.test/Docs?id=1#notes";
    let payload = STANDARD.encode(address);
    let item = json!({"kind":"bookmark","mime":"text/uri-list","title":"Notes","payload":payload});
    let key = insert(&tx, "topic", &item).unwrap();
    let command = json!({"resourceId":key,"hash":content::hash(address.as_bytes())});
    assert_eq!(
        read(&tx, &command, false).unwrap(),
        json!({"payload":payload})
    );
    assert_eq!(read(&tx, &command, true).unwrap(), json!({"url":address}));
    assert_eq!(
        read(&tx, &json!({"resourceId":key,"hash":"stale"}), false),
        Err(MISSING)
    );
    tx.execute("UPDATE resource_format SET kind='snippet'", [])
        .unwrap();
    assert_eq!(read(&tx, &command, true), Err(MISSING));
    tx.execute("UPDATE resource_blob SET bytes=X'41'", [])
        .unwrap();
    assert_eq!(read(&tx, &command, false), Err("storage_error"));
}
