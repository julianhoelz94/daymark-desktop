//! Parse meeting front matter, ordered agenda blocks, free prose, file references and templates.
use super::{
    inventory::{Inventory, id, text},
    json, tasks,
};
use crate::storage::valid_id;

/// One catalogue line has a stable block and three mandatory fields.
pub(super) fn templates(inv: &mut Inventory, body: &str) {
    for (i, line) in body.lines().enumerate() {
        if line.is_empty() || line.starts_with("# ") {
            continue;
        }
        let mut valid = false;
        if let Some((fields, block)) = line.strip_prefix("- ").and_then(|s| s.rsplit_once(" ^")) {
            let values = fields.split(" | ").collect::<Vec<_>>();
            if let [title, category, guidance] = values.as_slice()
                && values.iter().all(|v| text(v))
                && tasks::block(block)
            {
                let key = id("agenda_template", block);
                if inv.register("agenda_template", block, &key) {
                    inv.graph.add("agenda_template",json!({"id":key,"title":title,"guidance":guidance,"category":category,"position":i+1,"version":1,"archived":0}));
                }
                valid = true;
            }
        }
        if !valid {
            inv.warn(
                "invalidTemplate",
                &format!("Module Tasklist.md · {}", i + 1),
            );
        }
    }
}

/// A generated meeting has a UUID and optional local day. Missing IDs are never inferred from titles.
fn header<'a>(
    inv: &mut Inventory,
    path: &str,
    body: &'a str,
) -> Option<(&'a str, Option<&'a str>, &'a str, &'a str)> {
    let (meta, rest) = body.strip_prefix("---\n")?.split_once("\n---\n")?;
    let mut uid = None;
    let mut day = None;
    for line in meta.lines() {
        match line.split_once(": ")? {
            ("id", value) if valid_id(value) && uid.is_none() => uid = Some(value),
            ("date", value) if tasks::day(value) && day.is_none() => day = Some(value),
            _ => inv.warn("unparsed", &format!("{path} · {line}")),
        }
    }
    let rest = rest.strip_prefix("# ")?;
    let (title, lines) = rest.split_once('\n').unwrap_or((rest, ""));
    text(title).then_some((uid?, day, title, lines))
}

/// Cursor for a single meeting. A malformed question clears the reply target.
#[derive(Default)]
struct Agenda {
    /// Last valid point ID.
    current: Option<String>,
    /// Retained freeform lines.
    prose: Vec<String>,
    /// Explicit outcomes.
    decisions: Vec<String>,
    /// Source order.
    position: usize,
}

/// Add a keyed question or an exact reply without consulting mutable titles.
fn agenda(inv: &mut Inventory, cursor: &mut Agenda, uid: &str, line: &str, location: &str) {
    let question = line.starts_with("? ");
    if question {
        cursor.current = None;
    }
    let Some((value, block)) = line[2..].rsplit_once(" ^") else {
        return inv.warn("unparsed", location);
    };
    if !text(value) || !tasks::block(block) {
        return inv.warn("unparsed", location);
    }
    let key = format!("{uid}#^{block}");
    let kind = if question { "point" } else { "reply" };
    let target = id(kind, &key);
    if !question && cursor.current.is_none() {
        return inv.warn("unresolved", location);
    }
    if !inv.register(kind, &key, &target) {
        return;
    }
    if question {
        cursor.position += 1;
        inv.graph.add(
            "point",
            json!({"id":target,"meeting_id":uid,"text":value,"position":cursor.position}),
        );
        cursor.current = Some(target);
    } else {
        inv.graph.add(
            "reply",
            json!({"id":target,"point_id":cursor.current,"text":value}),
        );
    }
}

/// Process only recognized directives, retaining unmarked prose in its original order.
fn content(inv: &mut Inventory, topic: &str, path: &str, uid: &str, lines: &str) -> Agenda {
    let mut cursor = Agenda::default();
    for (i, line) in lines.lines().enumerate() {
        let location = format!("{path} · {}", i + 1);
        let body = line.trim();
        if body.starts_with("- [") {
            tasks::line(inv, path, body, &location);
        } else if body.starts_with("? ") || body.starts_with("> ") {
            agenda(inv, &mut cursor, uid, body, &location);
        } else if let Some(name) = body.strip_prefix("![[").and_then(|s| s.strip_suffix("]]")) {
            inv.assets
                .push((topic.into(), "meeting".into(), uid.into(), name.into()));
        } else if let Some(value) = body.strip_prefix("Decision: ") {
            cursor.decisions.push(value.into());
        } else {
            if body.starts_with('@') || body.contains("![[") {
                inv.warn("unparsed", &location);
            }
            cursor.prose.push(line.into());
        }
    }
    cursor
}

/// Notes without meeting metadata may supply tasks or a named board.
fn loose(inv: &mut Inventory, path: &str, topic: &str, body: &str) {
    for (i, line) in body.lines().map(str::trim).enumerate() {
        let location = format!("{path} · {}", i + 1);
        if line.starts_with("- [") {
            tasks::line(inv, path, line, &location);
        } else if let Some(title) = line.strip_prefix("# Board: ").filter(|name| text(name)) {
            inv.boards.push(json!({"topicId":topic,"title":title}));
        } else if !line.is_empty() && !line.starts_with("# ") {
            inv.warn("unparsed", &location);
        }
    }
}

/// Read one note with normalized Markdown line endings.
pub(super) fn parse(inv: &mut Inventory, path: &str, topic: &str, body: &str) {
    let body = body.replace("\r\n", "\n");
    if !body.starts_with("---\n") {
        return loose(inv, path, topic, &body);
    }
    let Some((uid, day, title, lines)) = header(inv, path, &body) else {
        return inv.warn("unparsed", path);
    };
    if !inv.register("meeting", path, uid) {
        return;
    }
    let cursor = content(inv, topic, path, uid, lines);
    inv.graph.add("meeting",json!({"id":uid,"topic_id":topic,"title":title,"day":day,"note":cursor.prose.join("\n"),"decision":cursor.decisions.join("\n")}));
}
