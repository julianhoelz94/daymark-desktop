//! Normalize only the chosen task store. Identity is the exact path and local block.
use super::{
    Value,
    inventory::{Inventory, id, module, string, text},
    json, source,
};
use std::collections::{BTreeMap, BTreeSet};

/// Check Gregorian dates without time zone conversion or coercion of impossible days.
pub(super) fn day(day: &str) -> bool {
    if day.len() != 10 || !day.is_ascii() || day.as_bytes()[4] != b'-' || day.as_bytes()[7] != b'-'
    {
        return false;
    }
    if !day
        .bytes()
        .enumerate()
        .all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit())
    {
        return false;
    }
    let year = day[..4].parse::<u32>().unwrap_or_default();
    let month = day[5..7].parse::<u32>().unwrap_or_default();
    let day = day[8..].parse::<u32>().unwrap_or_default();
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let max = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => 28 + u32::from(leap),
        _ => 0,
    };
    year > 0 && day > 0 && day <= max
}

/// Blocks cannot include separators or whitespace.
pub(super) fn block(name: &str) -> bool {
    text(name)
        && name.len() <= 128
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
}

/// Interpret one independently generated Markdown record, preserving literal text and Unicode.
fn markdown(path: &str, line: &str) -> Option<Value> {
    let (state, content) = line.strip_prefix("- [")?.split_once("] ")?;
    let status = match state {
        " " => "todo",
        "x" | "X" => "completed",
        "-" => "not_relevant",
        ">" => "in_progress",
        "?" => "waiting",
        _ => return None,
    };
    let (body, block) = content.rsplit_once(" ^")?;
    let mut parts = body.split(" | ");
    let mut task = json!({"path":path,"block":block,"title":parts.next()?,"status":status});
    for part in parts {
        let (key, value) = part.split_once('=')?;
        if !matches!(key, "due" | "planned" | "parent" | "file") || task.get(key).is_some() {
            return None;
        }
        task[key] = json!(value);
    }
    Some(task)
}

/// An inactive copy contributes an omission only. It never creates a second task.
pub(super) fn line(inv: &mut Inventory, path: &str, line: &str, location: &str) {
    if inv.store != "markdown" {
        inv.warn("inactive", location)
    } else if let Some(task) = markdown(path, line) {
        inv.tasks.push(task)
    } else {
        inv.warn("unparsed", location)
    }
}

/// Validate the same fields for both adapters before constructing a task and its occurrence.
fn valid(task: &Value) -> bool {
    let path = string(&task["path"]);
    source::safe(path)
        && !path.contains("#^")
        && module(path).is_some()
        && block(string(&task["block"]))
        && text(string(&task["title"]))
        && matches!(
            string(&task["status"]),
            "todo" | "completed" | "in_progress" | "waiting" | "not_relevant"
        )
        && ["planned", "due"]
            .iter()
            .all(|k| task[k].is_null() || day(string(&task[k])))
}

/// Resolve a local block or an explicit cross-note path.
fn parent(path: &str, reference: &str) -> String {
    if reference.contains("#^") {
        reference.into()
    } else {
        format!("{path}#^{reference}")
    }
}

/// Keep hierarchy only where the complete chain resolves and contains no cycle.
fn hierarchy(inv: &mut Inventory, parents: BTreeMap<String, String>) {
    for (child, source) in &parents {
        let mut visited = BTreeSet::from([child]);
        let mut cursor = source;
        while visited.insert(cursor) {
            if let Some(ancestor) = parents.get(cursor) {
                cursor = ancestor;
            } else {
                break;
            }
        }
        let target = id("task", source);
        if parents.contains_key(cursor) || !inv.graph.rows.contains_key(&format!("task/{target}")) {
            inv.warn("missingParent", child);
        } else {
            inv.graph.add(
                "task_edge",
                json!({"task_id":id("task",child),"parent_id":target,"hidden":0,"follows_id":null}),
            );
        }
    }
}

/// Preserve independently identified duplicates and emit an individual warning about matching titles.
pub(super) fn normalize(inv: &mut Inventory) {
    let mut parents = BTreeMap::new();
    let mut titles = BTreeSet::new();
    for task in std::mem::take(&mut inv.tasks) {
        let path = string(&task["path"]);
        let key = format!("{path}#^{}", string(&task["block"]));
        if !valid(&task) {
            inv.warn("unparsed", &key);
            continue;
        }
        let topic = id("topic", module(path).unwrap());
        if !inv.graph.rows.contains_key(&format!("topic/{topic}")) {
            continue;
        }
        let task_id = id("task", &key);
        if !inv.register("task", &key, &task_id) {
            continue;
        }
        if !titles.insert(string(&task["title"]).trim().to_lowercase()) {
            inv.warn("sameTitle", &key);
        }
        inv.graph.add("task",json!({"id":task_id,"topic_id":topic,"title":task["title"],"deleted":0,"priority":0,"focus":0}));
        let days = task["planned"].as_str().into_iter().collect::<Vec<_>>();
        let occurrence = id("occurrence", &key);
        inv.register("occurrence", &key, &occurrence);
        inv.graph.add("occurrence",json!({"id":occurrence,"task_id":task_id,"due_day":task["due"],"status":task["status"],"original_key":null,"planned":days}));
        if let Some(value) = task["parent"].as_str() {
            parents.insert(key, parent(path, value));
        }
        if let Some(file) = task["file"].as_str() {
            inv.assets
                .push((topic, "task".into(), task_id, file.into()));
        }
    }
    hierarchy(inv, parents);
}
