//! Build a deterministic proposal solely from generated source records and reviewed topic labels.
use super::{INVALID, Result, Value, json, rows::Graph, source};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use uuid::Uuid;

/// Configuration for the generated source format.
const CONFIG: &str = ".obsidian/plugins/daymark/data.json";
/// Editable global catalogue.
const TEMPLATES: &str = "Daymark/Module Tasklist.md";
/// Human labels keyed only by offered topic UUIDs.
pub(super) type Names = BTreeMap<String, String>;
/// Canonical source mapping retained in the import receipt.
#[derive(Default)]
pub(super) struct Inventory {
    /// Portable records and exact referenced bytes.
    pub graph: Graph,
    /// Relative source identities to stable destination IDs.
    pub ids: Names,
    /// Folder labels for correcting or reinstating an excluded module.
    pub folders: Names,
    /// Module assignments keyed by opaque topic ID.
    pub names: Names,
    /// Individually reviewable omissions, ambiguities and archived copies.
    pub warnings: Vec<Value>,
    /// Original board titles mapped to topic-filtered views.
    pub boards: Vec<Value>,
    /// Active task source, empty only until explicitly chosen.
    pub store: String,
    /// Whether this choice was required from the reviewer.
    pub manual: bool,
    /// Only tasks from the active store.
    pub tasks: Vec<Value>,
    /// Asset references awaiting resolution against captured bytes.
    pub assets: Vec<(String, String, String, String)>,
}

/// Domain-separated identities remain stable across reruns and independent field edits.
pub(super) fn id(table: &str, reference: &str) -> String {
    let digest = Sha256::digest(format!("daymark-generated-v1/{table}/{reference}"));
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0xf) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes).to_string()
}

/// Simple string extraction. Missing fields are never treated as identity matches.
pub(super) fn string(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// Limit prose and names to valid portable text.
pub(super) fn text(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 65536 && !value.contains('\0')
}

/// Only a directly nested module inside Daymark can create a topic.
pub(super) fn module(path: &str) -> Option<&str> {
    let (folder, _) = path.strip_prefix("Daymark/")?.split_once('/')?;
    (!folder.eq_ignore_ascii_case("archive") && !folder.eq_ignore_ascii_case("resources"))
        .then_some(folder)
}

impl Inventory {
    /// Classify each omitted item at the exact source position.
    pub fn warn(&mut self, reason: &str, location: &str) {
        self.warnings
            .push(json!({"reason":reason,"location":location}));
    }

    /// Reject duplicate source identities without substituting a similar display name.
    pub fn register(&mut self, kind: &str, key: &str, target: &str) -> bool {
        let full = format!("{kind}/{key}");
        if self.ids.contains_key(&full) || self.graph.rows.contains_key(&format!("{kind}/{target}"))
        {
            self.warn("duplicateId", key);
            return false;
        }
        self.ids.insert(full, target.into());
        true
    }

    /// Map all observed module folders once, including modules found only in SQLite.
    fn topics(&mut self, tree: &source::Tree, labels: &Names) -> Result<()> {
        let paths = tree
            .keys()
            .map(String::as_str)
            .chain(self.tasks.iter().map(|t| string(&t["path"])));
        let mut titles = BTreeSet::new();
        let folders = paths
            .filter(|s| source::safe(s))
            .filter_map(module)
            .map(String::from)
            .collect::<BTreeSet<_>>();
        for (i, folder) in folders.into_iter().enumerate() {
            let topic = id("topic", &folder);
            let label = labels.get(&topic).unwrap_or(&folder);
            self.folders.insert(topic.clone(), folder.clone());
            if label.is_empty() {
                self.names.insert(topic, String::new());
                self.warn("excluded", &folder);
                continue;
            }
            if !text(label) || label.len() > 256 || label.chars().any(char::is_control) {
                return Err(INVALID);
            }
            if !titles.insert(
                label
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .to_lowercase(),
            ) {
                self.warn("duplicateTopic", &folder);
            }
            self.register("topic", &folder, &topic);
            self.names.insert(topic.clone(), label.trim().into());
            self.graph.add("topic",json!({"id":topic,"title":label.trim(),"color":(["#376F9B","#B35261","#308275"][i%3]),"archived":0,"position":i+1}));
        }
        Ok(())
    }

    /// Require a deliberate choice on absent, contradictory or unsupported configuration.
    fn select(
        &mut self,
        config: &Value,
        choice: &str,
        root: &Path,
        tree: &source::Tree,
    ) -> Result<()> {
        let store = string(&config["taskStore"]);
        let flag = config.get("sqliteEnabled");
        self.manual = !matches!(store, "sqlite" | "markdown")
            || flag.is_some_and(|v| v.as_bool() != Some(store == "sqlite"));
        if !self.manual && !choice.is_empty() && choice != store {
            return Err(INVALID);
        }
        self.store = if self.manual { choice } else { store }.into();
        match self.store.as_str() {
            "sqlite" => self.tasks = source::sqlite(root, tree)?,
            "markdown" if tree.contains_key(source::SQL) => self.warn("inactive", source::SQL),
            "" | "markdown" => (),
            _ => return Err(INVALID),
        }
        Ok(())
    }

    /// Keep corrupted notes and unsupported paths reviewable without interpreting arbitrary content.
    fn note(&mut self, path: &str, data: &[u8]) {
        let Ok(body) = std::str::from_utf8(data) else {
            return self.warn("unparsed", path);
        };
        if path == TEMPLATES {
            return super::notes::templates(self, body);
        }
        let Some(folder) = module(path) else {
            return self.warn("unparsed", path);
        };
        let topic = id("topic", folder);
        if self.graph.rows.contains_key(&format!("topic/{topic}")) {
            super::notes::parse(self, path, &topic, body);
        }
    }

    /// Count records by entity, including embedded prose and supported preferences.
    pub fn summary(&self) -> Value {
        let (mut counts, mut topics) = super::rows::totals(&self.graph);
        counts["board"] = json!(self.boards.len());
        for board in &self.boards {
            let topic = string(&board["topicId"]);
            let count = topics[topic]["board"].as_u64().unwrap_or_default();
            topics[topic]["board"] = json!(count + 1);
        }
        json!({"store":self.store,"manual":self.manual,"counts":counts,"topics":topics,"names":self.names,"folders":self.folders,"mapping":self.ids,"warnings":self.warnings,"boards":self.boards})
    }
}

/// Parse recognized data exactly once per proposal. A change of mapping builds a new proposal.
pub(super) fn scan(
    root: &Path,
    tree: &source::Tree,
    store: &str,
    names: &Names,
    device: &str,
) -> Result<Inventory> {
    bound(tree)?;
    let mut inv = Inventory::default();
    let config = tree
        .get(CONFIG)
        .and_then(|b| serde_json::from_slice::<Value>(b).ok())
        .filter(Value::is_object);
    if tree.contains_key(CONFIG) && config.is_none() {
        inv.warn("unparsed", CONFIG)
    }
    let config = config.unwrap_or(Value::Null);
    inv.select(&config, store, root, tree)?;
    if inv.store.is_empty() {
        inv.names = names.clone();
        return Ok(inv);
    }
    inv.topics(tree, names)?;
    for (path, data) in tree {
        if path.starts_with("Daymark/Archive/") {
            inv.warn("archive", path);
        } else if path.ends_with(".md") {
            inv.note(path, data);
        }
    }
    super::tasks::normalize(&mut inv);
    super::links::catalogue(&mut inv, &config, tree, device);
    if inv.graph.rows.len() > 50000 || inv.warnings.len() > 20000 {
        return Err(INVALID);
    }
    Ok(inv)
}

/// Limit metadata expansion before materializing many tiny records or warning messages.
fn bound(tree: &source::Tree) -> Result<()> {
    if tree.get(CONFIG).is_some_and(|bytes| bytes.len() > 2 << 20) {
        return Err(INVALID);
    }
    let mut remaining = 100_000usize;
    for (path, bytes) in tree {
        if path.ends_with(".md") {
            if bytes.len() > 4 << 20 {
                return Err(INVALID);
            }
            let lines = bytes.split(|byte| *byte == b'\n').count();
            remaining = remaining.checked_sub(lines).ok_or(INVALID)?;
        }
    }
    Ok(())
}
