//! Resolve generated registries, supported settings and referenced resources by exact key.
use super::{
    Value,
    inventory::{Inventory, id, string, text},
    json, source, tasks,
};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

/// Look up a canonical identity or leave the caller to record a precise unresolved warning.
fn lookup<'a>(inv: &'a Inventory, kind: &str, key: &str) -> Option<&'a str> {
    inv.ids.get(&format!("{kind}/{key}")).map(String::as_str)
}

/// Preserve distinct action and agenda semantics. Never choose by title.
fn link(inv: &mut Inventory, item: &Value) -> Option<()> {
    let kind = string(&item["kind"]);
    let meeting = string(&item["meeting"]);
    let task = lookup(inv, "task", string(&item["task"]))?.to_owned();
    if !inv.graph.rows.contains_key(&format!("meeting/{meeting}")) {
        return None;
    }
    let point = lookup(
        inv,
        "point",
        &format!("{meeting}#^{}", string(&item["point"])),
    );
    let reply = lookup(
        inv,
        "reply",
        &format!("{meeting}#^{}", string(&item["reply"])),
    );
    if (item.get("point").is_some() != point.is_some())
        || (item.get("reply").is_some() != reply.is_some())
    {
        return None;
    }
    if let Some(r) = reply
        && inv.graph.rows[&format!("reply/{r}")]["point_id"] != point?
    {
        return None;
    }
    let key = match kind {
        "action" => format!("action/{task}"),
        "agenda" if reply.is_none() => format!("agenda/{}/{task}", point?),
        _ => return None,
    };
    let target = id("meeting_task", &key);
    let row = json!({"id":target,"kind":kind,"meeting_id":meeting,"point_id":point,"reply_id":reply,"task_id":task});
    if inv.register("meeting_task", &key, &target) {
        inv.graph.add("meeting_task", row);
    }
    Some(())
}

/// Carryovers refer to point identities, never a repeated question.
fn carry(inv: &mut Inventory, item: &Value) -> Option<()> {
    let source = lookup(inv, "point", string(&item["source"]))?;
    let target = lookup(inv, "point", string(&item["target"]))?;
    let root = lookup(
        inv,
        "point",
        string(item.get("root").unwrap_or(&item["source"])),
    )?;
    let meeting = &inv.graph.rows[&format!("point/{target}")]["meeting_id"];
    if source == target
        || root == target
        || inv.graph.rows[&format!("point/{source}")]["meeting_id"] == *meeting
    {
        return None;
    }
    if inv.graph.rows.iter().any(|(k, r)| {
        k.starts_with("point_origin/") && r["root_id"] == root && r["destination_id"] == *meeting
    }) {
        return None;
    }
    let row = json!({"point_id":target,"source_id":source,"root_id":root,"destination_id":meeting});
    inv.graph.add("point_origin", row).then_some(())
}

/// Goals keep their own identity even when a linked task has moved.
fn goal(inv: &mut Inventory, item: &Value) -> Option<()> {
    let title = string(&item["title"]);
    let key = string(&item["id"]);
    let tasks = item["tasks"].as_array()?;
    if !tasks::block(key) || !text(title) || title.chars().count() > 160 {
        return None;
    }
    let target = id("goal", key);
    if !inv.register("goal", key, &target) {
        return Some(());
    }
    inv.graph.add("goal", json!({"id":target,"title":title}));
    for reference in tasks {
        if let Some(task) = lookup(inv, "task", string(reference)) {
            let row = json!({"goal_id":target,"task_id":task});
            if !inv.graph.add("goal_task", row) {
                inv.warn("duplicateId", string(reference));
            }
        } else {
            inv.warn("unresolved", string(reference));
        }
    }
    Some(())
}

/// Never activate a timer or designate a notification device as a side effect of import.
fn focus(inv: &mut Inventory, item: &Value, device: &str) -> Option<()> {
    let occurrence = lookup(inv, "occurrence", string(&item["task"]))?.to_owned();
    let start = item["started"].as_u64()?;
    let stop = item["stopped"].as_u64()?;
    let key = string(&item["id"]);
    if stop < start || stop > 253402300799 || !tasks::block(key) {
        return None;
    }
    let target = id("focus_session", key);
    if inv.register("focus_session", key, &target) {
        inv.graph.add("focus_session",json!({"id":target,"device_id":device,"occurrence_id":occurrence,"started":start,"stopped":stop}));
    }
    Some(())
}

/// Daily reports are independent of focus durations.
fn hours(inv: &mut Inventory, item: &Value) -> Option<()> {
    let day = item["day"].as_str()?;
    let minutes = item["minutes"].as_u64()?;
    if !tasks::day(day) || minutes > 1440 {
        return None;
    }
    let target = id("daily_hours", day);
    if inv.register("daily_hours", day, &target) {
        inv.graph.add(
            "daily_hours",
            json!({"day":day,"id":target,"minutes":minutes}),
        );
    }
    Some(())
}

/// Support the portable bin-retention setting only. Device settings always require new consent.
fn preferences(inv: &mut Inventory, values: &Value) {
    let Some(settings) = values.as_object() else {
        return inv.warn("unparsed", "preferences");
    };
    for (field, val) in settings {
        if field == "retentionDays" && val.as_u64().is_some_and(|n| (1..=3650).contains(&n)) {
            inv.graph.add("recycle_policy", json!({"id":1,"days":val}));
        } else {
            inv.warn("unparsed", &format!("preferences · {field}"))
        }
    }
}

/// A generated link cannot turn configuration, credentials or a database into a
/// readable attachment. Match case variants and Windows trailing separators as well.
fn private_component(part: &str) -> bool {
    let name = part.trim_end_matches([' ', '.']).to_ascii_lowercase();
    let stem = name.split('.').next().unwrap_or_default();
    if matches!(
        stem,
        "" | "config"
            | "configuration"
            | "settings"
            | "credentials"
            | "secrets"
            | "database"
            | "databases"
    ) {
        return true;
    }
    let extension = name.rsplit_once('.').map_or("", |(_, ext)| ext);
    let kind = extension.split('-').next().unwrap_or_default();
    matches!(
        kind,
        "db" | "db3"
            | "sqlite"
            | "sqlite3"
            | "sql"
            | "daymark"
            | "json"
            | "json5"
            | "cfg"
            | "conf"
            | "ini"
            | "toml"
            | "yaml"
            | "yml"
            | "env"
            | "key"
            | "pem"
            | "p12"
            | "pfx"
    )
}

/// Check captured bytes as well as the reference so a renamed SQLite file stays excluded.
fn allowed_asset(name: &str, data: &[u8]) -> bool {
    source::safe(name)
        && !name.split('/').any(private_component)
        && !data.is_empty()
        && data.len() <= 8 << 20
        && !data.starts_with(b"SQLite format 3\0")
        && !data.starts_with(b"# Daymark other recipient ")
}

/// Keep bytes opaque and deduplicated. A reference cannot read outside the captured tree.
fn assets(inv: &mut Inventory, tree: &source::Tree) {
    let mut seen = BTreeSet::new();
    for (topic, kind, owner, name) in std::mem::take(&mut inv.assets) {
        let Some(bytes) = tree.get(&name).filter(|data| allowed_asset(&name, data)) else {
            inv.warn("missingAsset", &name);
            continue;
        };
        let filename = name.rsplit('/').next().unwrap();
        if filename.chars().count() > 255 || filename.trim().is_empty() {
            inv.warn("missingAsset", &name);
            continue;
        }
        let key = format!("{topic}/{name}");
        let target = id("resource", &key);
        if seen.insert(key.clone()) {
            let hash = format!("{:x}", Sha256::digest(bytes));
            inv.graph
                .blobs
                .entry(hash.clone())
                .or_insert_with(|| bytes.clone());
            inv.register("resource", &key, &target);
            inv.graph.add(
                "resource",
                json!({"id":target,"topic_id":topic,"title":filename,"hash":hash}),
            );
            inv.graph.add("resource_format",json!({"resource_id":target,"kind":"file","mime":"application/octet-stream","filename":filename}));
        }
        let row = json!({format!("{kind}_id"):owner,"resource_id":target});
        inv.graph.add(&format!("{kind}_resource"), row);
    }
}

/// Exact source names, one warning per malformed section or unresolved relationship.
pub(super) fn catalogue(inv: &mut Inventory, config: &Value, tree: &source::Tree, device: &str) {
    assets(inv, tree);
    let Some(entries) = config.as_object() else {
        return;
    };
    for (name, values) in entries {
        if matches!(name.as_str(), "taskStore" | "sqliteEnabled") {
            continue;
        }
        if name == "preferences" {
            preferences(inv, values);
            continue;
        }
        let Some(items) = values.as_array() else {
            inv.warn("unparsed", name);
            continue;
        };
        for (index, item) in items.iter().enumerate() {
            let valid = match name.as_str() {
                "links" => link(inv, item),
                "carryovers" => carry(inv, item),
                "goals" => goal(inv, item),
                "focus" => focus(inv, item, device),
                "hours" => hours(inv, item),
                _ => None,
            };
            if valid.is_none() {
                inv.warn("unresolved", &format!("{name} · {}", index + 1));
            }
        }
    }
}
