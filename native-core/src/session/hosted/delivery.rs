//! Change-level deduplication and independent, encrypted resource streams.
use super::{BAD, channel::Channel, hash};
use crate::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Ordered service notifications identify encrypted fragments, never the underlying records.
#[derive(serde::Deserialize)]
struct Message {
    /// Next committed server position.
    cursor: u64,
    /// Every action in the encrypted packet.
    ids: Vec<String>,
    /// SHA-256 addresses in transmission order.
    chunks: Vec<String>,
}

/// The controller must commit or compare every result before confirming progress.
pub(super) enum Round {
    /// An unchanged cursor with no local queue requires no disk write.
    Idle,
    /// Original verified packet, ready for the local transaction.
    Incoming(Vec<u8>, u64),
    /// Poll again to receive the committed upload, including a retry after interruption.
    Sent,
    /// All original actions have been durably seen on the service.
    Confirmed(Vec<u8>),
}

/// Collect all active and removed resource rows referenced in the selected actions.
fn hashes(changes: &[Value]) -> Result<BTreeSet<String>> {
    let mut keys = BTreeSet::new();
    for change in changes {
        for row in change["rows"].as_array().ok_or(BAD)? {
            if row["table"] != "resource" {
                continue;
            }
            let key = row["after"]["hash"]
                .as_str()
                .or_else(|| row["before"]["hash"].as_str())
                .ok_or(BAD)?;
            keys.insert(key.to_owned());
        }
    }
    Ok(keys)
}

impl Channel {
    /// Encrypt each resource only once per acknowledged history. No plaintext content hash is exposed.
    fn resources(
        &self,
        packet: &Value,
        changes: &[Value],
    ) -> Result<BTreeMap<String, Vec<String>>> {
        let mut items = BTreeMap::new();
        for key in hashes(changes)? {
            let parts = if let Some(existing) = self.book.blobs.get(&key) {
                existing.clone()
            } else {
                let bytes = STANDARD
                    .decode(packet["blobs"][&key].as_str().ok_or(BAD)?)
                    .map_err(|_| BAD)?;
                if hash(&bytes) != key {
                    return Err(BAD);
                }
                self.send(&bytes)?
            };
            items.insert(key, parts);
        }
        Ok(items)
    }

    /// Retain the complete dependency order, but send only rows unknown to the service.
    fn push(&self, raw: Vec<u8>) -> Result<Round> {
        let mut packet: Value = serde_json::from_slice(&raw).map_err(|_| BAD)?;
        let changes = packet["changes"].as_array_mut().ok_or(BAD)?;
        changes.retain(|c| {
            !self
                .book
                .delivered
                .contains(c["id"].as_str().unwrap_or_default())
        });
        if changes.is_empty() {
            return Ok(Round::Confirmed(raw));
        }
        let ids = changes.iter().map(|c| c["id"].clone()).collect::<Vec<_>>();
        let assets = self.resources(&packet, packet["changes"].as_array().ok_or(BAD)?)?;
        let references = assets.values().flatten().collect::<BTreeSet<_>>();
        if references.len() > 512 || ids.len() > 20000 {
            return Err("protection_size");
        }
        packet["blobs"] = json!(assets);
        let raw = serde_json::to_vec(&packet).map_err(|_| BAD)?;
        if raw.len() > 127 * 1024 * 1024 {
            return Err("protection_size");
        }
        let chunks = self.send(&raw)?;
        self.call(json!({"kind":"publish","ids":ids,"chunks":chunks,"resources":references}))?;
        Ok(Round::Sent)
    }

    /// Verify an authenticated resource index before turning it back into the shared wire contract.
    fn receive(&mut self, notice: Message, head: u64) -> Result<Round> {
        if notice.cursor != self.book.cursor + 1 || notice.ids.is_empty() {
            return Err(BAD);
        }
        let raw = self.read(&notice.chunks, 256)?;
        let mut packet: Value = serde_json::from_slice(&raw).map_err(|_| BAD)?;
        let changes = packet["changes"].as_array().ok_or(BAD)?;
        if !changes
            .iter()
            .map(|c| &c["id"])
            .eq(notice.ids.iter().map(|s| s as &str))
        {
            return Err(BAD);
        }
        let assets: BTreeMap<String, Vec<String>> =
            serde_json::from_value(packet["blobs"].take()).map_err(|_| BAD)?;
        if !hashes(packet["changes"].as_array().ok_or(BAD)?)?
            .iter()
            .eq(assets.keys())
        {
            return Err(BAD);
        }
        packet["blobs"] = self.download(assets)?;
        let body = serde_json::to_vec(&packet).map_err(|_| BAD)?;
        self.book.delivered.extend(notice.ids);
        self.book.cursor = notice.cursor;
        Ok(Round::Incoming(
            body,
            head.checked_sub(self.book.cursor).ok_or(BAD)?,
        ))
    }

    /// Download each resource at most once locally. Reconciliation checks retained blobs again.
    fn download(&mut self, assets: BTreeMap<String, Vec<String>>) -> Result<Value> {
        let mut output = json!({});
        let mut budget = 512usize;
        for (key, chunks) in assets {
            budget = budget.checked_sub(chunks.len()).ok_or(BAD)?;
            if self.book.blobs.get(&key) == Some(&chunks) {
                continue;
            }
            let bytes = self.read(&chunks, 18)?;
            if hash(&bytes) != key {
                return Err(BAD);
            }
            output[&key] = json!(STANDARD.encode(bytes));
            self.book.blobs.insert(key, chunks);
        }
        Ok(output)
    }

    /// Resolve every outstanding notification before attempting to append local work.
    pub fn exchange(&mut self, raw: Option<Vec<u8>>) -> Result<Round> {
        let mut response = self.call(json!({"kind":"pull"}))?;
        if response["head"] == self.book.cursor {
            return raw.map_or(Ok(Round::Idle), |bytes| self.push(bytes));
        }
        let notice = serde_json::from_value(response["next"].take()).map_err(|_| BAD)?;
        self.receive(notice, response["head"].as_u64().ok_or(BAD)?)
    }
}
