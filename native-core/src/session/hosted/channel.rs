//! Client calls for one account, repository and history. No unchecked URL parameters or cursor jumps.
use super::{
    BAD, hash,
    net::Net,
    profile::{Account, Book, Scope},
};
use crate::{
    Result,
    storage::{Keys, valid_id},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use ureq::http::Request;

/// Maximum ciphertext fragment in the independent transfer protocol.
const BLOCK: usize = 512 * 1024;
/// No storage owner crosses into the worker thread.
pub(super) struct Channel {
    /// User-selected service and scoped credentials.
    pub account: Account,
    /// Immutable job identity.
    pub scope: Scope,
    /// Most recent durable service position.
    pub book: Book,
    /// Client-side encryption only.
    pub keys: Keys,
    /// Cancellable request adapter.
    pub net: Net,
}

impl Channel {
    /// Apply authorization even on small reads. Require the exact server instance on every response.
    pub fn call(&self, mut body: Value) -> Result<Value> {
        body["protocol"] = json!(1);
        body["repository"] = json!(self.scope.repository);
        body["history"] = json!(self.scope.history);
        body["device"] = json!(self.scope.device);
        body["epoch"] = json!(self.book.epoch);
        body["cursor"] = json!(self.book.cursor);
        let target = format!("{}/v1/relay", self.account.site);
        let request = Request::post(target)
            .header("Content-Type", "application/json")
            .header(
                "Authorization",
                format!("Bearer {}", self.account.access.as_str()),
            )
            .header("X-Daymark-Key", self.account.proof.as_str());
        let result = self
            .net
            .send(request, &serde_json::to_vec(&body).map_err(|_| BAD)?)?;
        let epoch = result["epoch"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or(BAD)?;
        let stale = self.book.epoch.as_ref().is_some_and(|known| known != epoch);
        if stale || result["head"].as_u64().ok_or(BAD)? < self.book.cursor {
            return Err("sync_identity");
        }
        Ok(result)
    }
    /// Encrypt one complete object first. Hash and transfer only ciphertext fragments.
    pub fn send(&self, plain: &[u8]) -> Result<Vec<String>> {
        let mut addresses = vec![];
        for chunk in self.keys.encrypt(plain)?.chunks(BLOCK) {
            let address = hash(chunk);
            let result =
                self.call(json!({"kind":"put","hash":address,"bytes":STANDARD.encode(chunk)}))?;
            if result["hash"] != address {
                return Err(BAD);
            }
            addresses.push(address);
        }
        Ok(addresses)
    }
    /// Verify each fragment before decrypting. An incomplete stream cannot become an action.
    pub fn read(&self, addresses: &[String], limit: usize) -> Result<Vec<u8>> {
        if addresses.is_empty() || addresses.len() > limit {
            return Err(BAD);
        }
        let mut cipher = Vec::new();
        for address in addresses {
            if address.len() != 64 {
                return Err(BAD);
            }
            let result = self.call(json!({"kind":"get","hash":address}))?;
            let chunk = STANDARD
                .decode(result["bytes"].as_str().ok_or(BAD)?)
                .map_err(|_| BAD)?;
            if chunk.len() > BLOCK || hash(&chunk) != *address {
                return Err(BAD);
            }
            cipher.extend(chunk);
        }
        self.keys.decrypt(&cipher)
    }
}
