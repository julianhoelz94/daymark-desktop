//! Field-wise three-way review. A title never identifies a record.
use super::{
    Result, Value,
    inventory::Names,
    json,
    rows::{Graph, Records},
};
use std::collections::BTreeSet;

/// A proposal is never publishable with an unresolved or extraneous decision.
pub(super) const CONFLICT: &str = "migration_conflict";

/// Determine the provenance of each changed value, including absent whole records.
fn category(base: &Value, pilot: &Value, source: &Value, whole: bool) -> &'static str {
    if pilot == source {
        return "both";
    }
    if whole && !base.is_null() && (pilot.is_null() || source.is_null()) {
        if base != source && base != pilot {
            return "deleteConflict";
        }
        return if pilot.is_null() {
            "pilotDeleted"
        } else {
            "sourceDeleted"
        };
    }
    match (source == base, pilot == base, whole) {
        (true, _, true) => "pilotAdded",
        (true, _, false) => "pilotEdit",
        (_, true, true) => "sourceAdded",
        (_, true, false) => "sourceEdit",
        (_, _, true) => "unmatched",
        _ => "conflict",
    }
}

/// Derive the exact list of changed records and fields with stable decision keys.
fn changes(base: &Records, pilot: &Records, source: &Records) -> Vec<Value> {
    let keys = base
        .keys()
        .chain(pilot.keys())
        .chain(source.keys())
        .collect::<BTreeSet<_>>();
    let mut changes = Vec::new();
    for key in keys {
        let get = |rows: &Records| rows.get(key).cloned().unwrap_or_default();
        let (b, p, s) = (get(base), get(pilot), get(source));
        if b == p && p == s {
            continue;
        }
        if b.is_null() || p.is_null() || s.is_null() {
            changes.push(change(key, "", &b, &p, &s));
            continue;
        }
        let Some(fields) = p.as_object() else {
            continue;
        };
        let changed = fields
            .keys()
            .filter(|field| b[*field] != p[*field] || b[*field] != s[*field]);
        changes.extend(changed.map(|field| change(key, field, &b[field], &p[field], &s[field])));
    }
    changes
}

/// Include visible field values locally while excluding binary attachments and absolute paths.
fn change(key: &str, field: &str, b: &Value, p: &Value, s: &Value) -> Value {
    let kind = category(b, p, s, field.is_empty());
    let required = matches!(
        kind,
        "conflict" | "deleteConflict" | "pilotDeleted" | "sourceDeleted" | "unmatched"
    );
    json!({"key":key,"field":field,"kind":kind,"required":required,"base":b,"pilot":p,"source":s})
}

/// Check the combined set of topic identities, including archived topics, against
/// the exact whitespace and Unicode case rules used for ordinary local edits.
fn duplicate(rows: &Records) -> Option<String> {
    let mut keys = BTreeSet::new();
    rows.iter()
        .filter(|(id, _)| id.starts_with("topic/"))
        .filter_map(|(_, row)| row["title"].as_str())
        .find(|name| !keys.insert(crate::meetings::topics::key(name)))
        .map(str::to_owned)
}

/// One fixed comparison, reused at consent instead of trusting a renderer diff.
pub(super) struct Comparison {
    /// Local-only original pilot records, independent of the import proposal.
    pub pilot: Graph,
    /// Ordered review rows.
    pub changes: Vec<Value>,
}

impl Comparison {
    /// Compare a fresh import with both frozen baseline and live pilot.
    pub fn new(base: &Records, pilot: Graph, source: &Graph) -> Self {
        Self {
            changes: changes(base, &pilot.rows, &source.rows),
            pilot,
        }
    }

    /// Warn before approval about unambiguous collisions. Leave disputed names out
    /// until the user actually chooses a side, since a choice can remove the collision.
    pub fn duplicate_title(&self, source: &Graph) -> Result<Option<String>> {
        let mut topics: Records = source
            .rows
            .iter()
            .filter(|(id, _)| id.starts_with("topic/"))
            .map(|(id, row)| (id.clone(), row.clone()))
            .collect();
        for diff in &self.changes {
            let key = diff["key"].as_str().ok_or(CONFLICT)?;
            if !key.starts_with("topic/") || !matches!(diff["field"].as_str(), Some("" | "title")) {
                continue;
            }
            if diff["required"] == true {
                topics.remove(key);
            } else if diff["source"] == diff["base"] {
                apply(&mut topics, diff)?;
            }
        }
        Ok(duplicate(&topics))
    }

    /// Retain both independent edits. Deleting a record always needs explicit approval.
    pub fn resolve(self, mut result: Graph, mut decisions: Names) -> Result<Graph> {
        for (index, diff) in self.changes.iter().enumerate() {
            let pilot = if diff["required"] == true {
                match decisions.remove(&index.to_string()).as_deref() {
                    Some("pilot") => true,
                    Some("source") => false,
                    _ => return Err(CONFLICT),
                }
            } else {
                diff["source"] == diff["base"]
            };
            if pilot {
                apply(&mut result.rows, diff)?;
            }
        }
        if !decisions.is_empty() {
            return Err(CONFLICT);
        }
        if duplicate(&result.rows).is_some() {
            return Err("duplicate_topic");
        }
        let known = result.order.iter().cloned().collect::<BTreeSet<_>>();
        result.order.extend(
            self.pilot
                .order
                .into_iter()
                .filter(|key| !known.contains(key)),
        );
        result.blobs.extend(self.pilot.blobs);
        Ok(result)
    }
}

/// Apply only values derived from the native pilot, never user-supplied replacement data.
fn apply(records: &mut Records, diff: &Value) -> Result<()> {
    let key = diff["key"].as_str().ok_or(CONFLICT)?;
    let field = diff["field"].as_str().ok_or(CONFLICT)?;
    if !field.is_empty() {
        records.get_mut(key).ok_or(CONFLICT)?[field] = diff["pilot"].clone();
    } else if diff["pilot"].is_null() {
        records.remove(key);
    } else {
        records.insert(key.into(), diff["pilot"].clone());
    }
    Ok(())
}
