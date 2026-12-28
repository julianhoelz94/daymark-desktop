//! Fresh directory per export. No user text ever becomes a path component.
use super::{
    BAD,
    records::{items, text},
};
use crate::{Result, meetings::resources};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::Transaction;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io::Write, path::Path};

/// Redact partial paths and platform errors.
const IO: &str = "storage_error";

/// Produce a spreadsheet-safe field. Preserve original text in the structured copy.
fn csv(fields: &[&str]) -> String {
    let cells: Vec<_> = fields
        .iter()
        .map(|value| {
            let trimmed = value.trim_start_matches(|c: char| {
                c.is_control() || c.is_whitespace() || c == '\u{feff}'
            });
            let prefix = if trimmed.starts_with(['=', '+', '-', '@'])
                || value.starts_with(['\t', '\n', '\r'])
            {
                "'"
            } else {
                ""
            };
            format!("\"{prefix}{}\"", value.replace('"', "\"\""))
        })
        .collect();
    cells.join(",") + "\r\n"
}

/// Occurrence-level CSV keeps independent dates and exact keys.
fn tasks(data: &Value) -> Result<String> {
    let names: BTreeMap<_, _> = items(&data["tasks"])
        .iter()
        .map(|t| (text(&t["id"]), text(&t["title"])))
        .collect();
    let mut out = csv(&[
        "occurrence",
        "task",
        "title",
        "status",
        "planned",
        "deadline",
    ]);
    for o in items(&data["occurrences"]) {
        let task = text(&o["taskId"]);
        let days = items(&o["planned"])
            .iter()
            .map(text)
            .collect::<Vec<_>>()
            .join(" ");
        out += &csv(&[
            text(&o["id"]),
            task,
            names.get(task).ok_or(BAD)?,
            text(&o["status"]),
            &days,
            text(&o["due"]),
        ]);
    }
    Ok(out)
}

/// Missing reports produce no row. A zero is an explicit 0:00.
fn hours(data: &Value) -> Result<String> {
    let mut out = csv(&["day", "minutes", "duration"]);
    for (day, value) in data["hours"].as_object().ok_or(BAD)? {
        let n = value.as_u64().ok_or(BAD)?;
        out += &csv(&[day, &n.to_string(), &format!("{}:{:02}", n / 60, n % 60)]);
    }
    Ok(out)
}

/// Encode every user punctuation character so copied text cannot become active Markdown.
fn literal(v: &Value) -> String {
    let mut result = String::new();
    for c in text(v).chars() {
        if c.is_ascii_punctuation() {
            result.push('\\');
        }
        if c != '\r' {
            result.push(c);
        }
    }
    result
}

/// Original names remain metadata. Inert suffixes prevent launching untrusted executables.
fn suffix(kind: &str, r: &Value) -> &'static str {
    if kind != "resources" {
        return "md";
    }
    match text(&r["mime"]) {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "application/pdf" => "pdf",
        "text/tab-separated-values" | "text/uri-list" | "text/plain" => "txt",
        _ if matches!(text(&r["kind"]), "table" | "snippet" | "bookmark" | "code") => "txt",
        _ => "bin",
    }
}

/// Map deterministic topic and item positions, including duplicate or illegal filenames.
fn paths(data: &mut Value) -> Result<String> {
    let mut index = String::from(
        "# Daymark\n\n[Records](records.json) · [Tasks](tasks.csv) · [Hours](hours.csv)\n\n",
    );
    let topics: BTreeMap<_, _> = items(&data["topics"])
        .iter()
        .enumerate()
        .map(|(i, r)| (text(&r["id"]).to_string(), (i + 1, literal(&r["title"]))))
        .collect();
    for kind in ["meetings", "tasks", "resources"] {
        index += &format!("## {kind}\n\n");
        for (n, item) in data[kind].as_array_mut().unwrap().iter_mut().enumerate() {
            let (topic, name) = topics.get(text(&item["topicId"])).ok_or(BAD)?;
            let path = format!("topic-{topic}/{kind}-{}.{}", n + 1, suffix(kind, item));
            let title = literal(&item["title"]).replace('\n', " ");
            index += &format!("- {name} · [{title}]({path})\n");
            item["path"] = json!(path);
        }
        index.push('\n');
    }
    Ok(index)
}

/// A fresh, relative link or a visibly unavailable target.
fn link(data: &Value, kind: &str, id: &Value) -> String {
    if let Some(r) = items(&data[kind]).iter().find(|r| r["id"] == *id) {
        return format!(
            "- [{}](../{})\n",
            literal(&r["title"]).replace('\n', " "),
            text(&r["path"])
        );
    }
    format!("- Outside selection · {}\n", literal(id))
}

/// Plain-text sections and relative navigation work without Daymark.
fn document(data: &Value, r: &Value, meeting: bool) -> String {
    let mut out = format!(
        "# {}\n\n[All records](../index.md)\n\n",
        literal(&r["title"])
    );
    let id = &r["id"];
    if meeting {
        out += &format!(
            "{}\n\n## Notes\n\n{}\n\n",
            literal(&r["day"]),
            literal(&r["note"])
        );
        for p in items(&data["points"])
            .iter()
            .filter(|p| p["meetingId"] == *id)
        {
            out += &format!("### {}\n\n", literal(&p["text"]));
            for answer in items(&data["replies"])
                .iter()
                .filter(|a| a["pointId"] == p["id"])
            {
                out += &format!("{}\n\n", literal(&answer["text"]));
            }
        }
        out += &format!("## Decision\n\n{}\n\n", literal(&r["decision"]));
    } else {
        for o in items(&data["occurrences"])
            .iter()
            .filter(|o| o["taskId"] == *id)
        {
            out += &format!(
                "- {} · Plan {} · Deadline {}\n",
                literal(&o["status"]),
                items(&o["planned"])
                    .iter()
                    .map(literal)
                    .collect::<Vec<_>>()
                    .join(", "),
                literal(&o["due"])
            );
        }
    }
    out += "\n## Links\n\n";
    let (source, kind, target) = if meeting {
        ("meetingId", "tasks", "taskId")
    } else {
        ("taskId", "meetings", "meetingId")
    };
    for l in items(&data["links"]).iter().filter(|l| l[source] == *id) {
        out += &link(data, kind, &l[target]);
    }
    for l in items(&data["attachments"])
        .iter()
        .filter(|l| l["id"] == *id)
    {
        out += &link(data, "resources", &l["resourceId"]);
    }
    out
}

/// Commit one fresh payload and verify actual bytes independently after closing the file.
fn put(root: &Path, path: &str, data: &[u8]) -> Result<Value> {
    let target = root.join(path);
    fs::create_dir_all(target.parent().ok_or(IO)?).map_err(|_| IO)?;
    let mut file = fs::File::create_new(&target).map_err(|_| IO)?;
    file.write_all(data)
        .and_then(|()| file.sync_all())
        .map_err(|_| IO)?;
    drop(file);
    if fs::read(target).map_err(|_| IO)? != data {
        return Err(IO);
    }
    Ok(json!({"path":path,"bytes":data.len(),"sha256":format!("{:x}",Sha256::digest(data))}))
}

/// Stream original resources one at a time through the ordinary hash-checked reader.
fn render(db: &Transaction<'_>, root: &Path, mut data: Value) -> Result<Value> {
    let index = paths(&mut data)?;
    let mut files = vec![
        put(root, "index.md", index.as_bytes())?,
        put(
            root,
            "records.json",
            &serde_json::to_vec_pretty(&data).map_err(|_| BAD)?,
        )?,
        put(root, "tasks.csv", tasks(&data)?.as_bytes())?,
        put(root, "hours.csv", hours(&data)?.as_bytes())?,
    ];
    for kind in ["meetings", "tasks"] {
        for r in items(&data[kind]) {
            files.push(put(
                root,
                text(&r["path"]),
                document(&data, r, kind == "meetings").as_bytes(),
            )?);
        }
    }
    for r in items(&data["resources"]) {
        let payload = resources::read(db, &json!({"resourceId":r["id"],"hash":r["hash"]}), false)?;
        let bytes = STANDARD.decode(text(&payload["payload"])).map_err(|_| IO)?;
        files.push(put(root, text(&r["path"]), &bytes)?);
    }
    Ok(
        json!({"format":1,"revision":data["revision"],"scope":data["scope"],"omitted":data["omitted"],"external":data["external"],"files":files}),
    )
}

/// The temporary tree remains clearly marked until every payload and the manifest are durable.
pub(super) fn publish(
    db: &Transaction<'_>,
    folder: &Path,
    name: &str,
    data: Value,
) -> Result<Value> {
    let destination = folder.join(name);
    let temp = tempfile::Builder::new()
        .prefix("Daymark-INCOMPLETE-")
        .tempdir_in(folder)
        .map_err(|_| IO)?;
    let manifest = render(db, temp.path(), data)?;
    put(
        temp.path(),
        "manifest.json",
        &serde_json::to_vec_pretty(&manifest).map_err(|_| IO)?,
    )?;
    if destination.try_exists().map_err(|_| IO)? {
        return Err("unsafe_path");
    }
    fs::rename(temp.path(), &destination).map_err(|_| IO)?;
    let _ = temp.keep();
    Ok(json!({"name":name,"files":items(&manifest["files"]).len()}))
}
