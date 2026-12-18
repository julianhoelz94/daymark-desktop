//! Google Drive application-file access, pinned account and folder, immutable preallocated file IDs.
use super::{
    http::{Net, Reply, header, json, success},
    oauth::field,
};
use crate::{Result, session::vault};
use serde_json::{Value, json};
use ureq::http::{Request, request::Builder};
use url::Url;
use zeroize::Zeroizing;

/// Drive's documented entry point. User configuration never supplies an API origin.
const API: &str = "https://www.googleapis.com/drive/v3";
/// Chunk bytes must be a multiple of 256 KiB except for the final fragment.
const CHUNK: usize = 4 * 256 * 1024;

/// A single-account connection. Verify the account on every refresh before file operations.
pub(super) struct Drive {
    /// An independent provider job.
    net: Net,
    /// Ephemeral access, never serialized.
    token: Zeroizing<String>,
    /// Native vault entry for a resumable session, which is itself a secret.
    session: String,
}

/// A provider ID cannot escape an API path segment or a quoted Drive query.
fn valid(id: &str) -> Result<&str> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("remote_incomplete");
    }
    Ok(id)
}

impl Drive {
    /// Restrict every request to the selected account's authenticated channel.
    pub fn new(net: Net, token: String, session: String) -> Self {
        Self {
            net,
            token: Zeroizing::new(format!("Bearer {token}")),
            session,
        }
    }

    /// Apply a single ephemeral credential with no forwarding or ambient cookies.
    fn send(&self, request: Builder, body: &[u8]) -> Result<Reply> {
        self.net
            .run(request.header("authorization", self.token.as_str()), body)
    }

    /// Identify the current account by stable ID, display its address separately.
    pub fn account(&self) -> Result<(String, String)> {
        let user = json(self.send(
            Request::get(format!(
                "{API}/about?fields=user%28permissionId%2CemailAddress%29"
            )),
            b"",
        )?)?;
        Ok((
            field(&user["user"], "permissionId")?.into(),
            field(&user["user"], "emailAddress")?.into(),
        ))
    }

    /// Page through app-visible files only. Do not treat partial results as definitive.
    fn find(&self, query: &str) -> Result<Vec<Value>> {
        let mut files = vec![];
        let mut next = String::new();
        for _ in 0..100 {
            let mut url = Url::parse(&format!("{API}/files")).map_err(|_| "remote_url")?;
            url.query_pairs_mut().extend_pairs([
                ("q", query),
                ("spaces", "drive"),
                ("pageSize", "1000"),
                ("fields", "nextPageToken,incompleteSearch,files(id,name)"),
            ]);
            if !next.is_empty() {
                url.query_pairs_mut().append_pair("pageToken", &next);
            }
            let page = json(self.send(Request::get(url.as_str()), b"")?)?;
            if page["incompleteSearch"] == true {
                return Err("remote_incomplete");
            }
            files.extend_from_slice(page["files"].as_array().ok_or("remote_incomplete")?);
            let Some(token) = page["nextPageToken"].as_str() else {
                return Ok(files);
            };
            next = token.into();
        }
        Err("remote_incomplete")
    }

    /// Select a unique app folder or create that exact folder on first enrollment.
    pub fn folder(&self, name: &str) -> Result<String> {
        let mime = "application/vnd.google-apps.folder";
        let escaped = name.replace('\\', "\\\\").replace('\'', "\\'");
        let files = self.find(&format!(
            "trashed=false and mimeType='{mime}' and name='{escaped}'"
        ))?;
        let file = match &files[..] {
            [] => json(self.send(
                Request::post(format!("{API}/files")).header("content-type", "application/json"),
                json!({"name":name,"mimeType":mime}).to_string().as_bytes(),
            )?)?,
            [one] => one.clone(),
            _ => return Err("drive_ambiguous"),
        };
        Ok(valid(field(&file, "id")?)?.into())
    }

    /// List opaque IDs and their associated candidate names in the enrolled folder.
    pub fn list(&self, folder: &str) -> Result<Vec<(String, String)>> {
        let files = self.find(&format!(
            "trashed=false and '{}' in parents",
            valid(folder)?
        ))?;
        files
            .iter()
            .map(|f| Ok((field(f, "name")?.into(), valid(field(f, "id")?)?.into())))
            .collect()
    }

    /// Persist this pre-generated identifier before any chunk can reach Drive.
    pub fn allocate(&self) -> Result<String> {
        let value = json(self.send(
            Request::get(format!("{API}/files/generateIds?count=1&space=drive")),
            b"",
        )?)?;
        Ok(valid(value["ids"][0].as_str().ok_or("remote_incomplete")?)?.into())
    }

    /// Verify ID, folder and name independently before accepting a media stream.
    pub fn read(&self, folder: &str, id: &str, name: &str) -> Result<Option<Vec<u8>>> {
        let url = format!("{API}/files/{}", valid(id)?);
        let reply = self.send(
            Request::get(format!("{url}?fields=id,name,parents,trashed")),
            b"",
        )?;
        if reply.status().as_u16() == 404 {
            return Ok(None);
        }
        let info = json(reply)?;
        if info["id"] != id
            || info["name"] != name
            || info["parents"] != json!([folder])
            || info["trashed"] != false
        {
            return Err("remote_incomplete");
        }
        let media = self.send(Request::get(format!("{url}?alt=media")), b"")?;
        if media.status().as_u16() != 200 {
            return Err("remote_incomplete");
        }
        Ok(Some(media.into_body()))
    }

    /// Remove an owned version only after the caller has checked its ciphertext digest.
    pub fn delete(&self, id: &str) -> Result<()> {
        success(self.send(Request::delete(format!("{API}/files/{}", valid(id)?)), b"")?)?;
        Ok(())
    }

    /// A recovered or returned upload URL must not leak the bearer to any other host.
    fn session_url(value: &str) -> Result<&str> {
        let url = Url::parse(value).map_err(|_| "remote_url")?;
        if url.origin().ascii_serialization() != "https://www.googleapis.com"
            || url.path() != "/upload/drive/v3/files"
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err("remote_url");
        }
        Ok(value)
    }

    /// Store the capability in the OS vault, never in the local journal.
    fn create(&self, folder: &str, id: &str, name: &str, size: usize) -> Result<String> {
        let req =
            Request::post("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable")
                .header("content-type", "application/json")
                .header("x-upload-content-length", size)
                .header("x-upload-content-type", "application/octet-stream");
        let body = json!({"name":name,"id":id,"parents":[folder]});
        let reply = success(self.send(req, body.to_string().as_bytes())?)?;
        let location = Self::session_url(header(&reply, "location")?)?;
        vault::set(&upload_key(&self.session, id), location)?;
        Ok(location.into())
    }

    /// Query the server's committed range after a restart. Missing Range means zero bytes.
    fn resume(&self, url: &str, size: usize) -> Result<Option<usize>> {
        let req = Request::put(Self::session_url(url)?)
            .header("content-range", format!("bytes */{size}"))
            .header("content-length", 0);
        let response = self.send(req, b"")?;
        match response.status().as_u16() {
            404 | 410 => Ok(None),
            308 if !response.headers().contains_key("range") => Ok(Some(0)),
            _ => Ok(Some(offset(response, size)?)),
        }
    }

    /// Recover a lost final response by direct ID lookup, without relying on search consistency.
    pub fn append(&self, folder: &str, id: &str, name: &str, data: &[u8]) -> Result<()> {
        if self.read(folder, id, name)?.is_none() {
            let saved = vault::get(&upload_key(&self.session, id)).ok();
            let position = saved
                .as_deref()
                .map(|url| self.resume(url, data.len()))
                .transpose()?
                .flatten();
            let (url, mut start) = match (saved, position) {
                (Some(url), Some(count)) => (url, count),
                _ => (self.create(folder, id, name, data.len())?, 0),
            };
            while start < data.len() {
                let end = (start + CHUNK).min(data.len());
                let range = format!("bytes {start}-{}/{}", end - 1, data.len());
                let reply = self.send(
                    Request::put(&url)
                        .header("content-range", range)
                        .header("content-type", "application/octet-stream"),
                    &data[start..end],
                )?;
                let count = offset(reply, data.len())?;
                if count <= start || count > end {
                    return Err("remote_incomplete");
                }
                start = count;
            }
        }
        if self.read(folder, id, name)?.as_deref() != Some(data) {
            return Err("remote_incomplete");
        }
        let _ = vault::remove(&upload_key(&self.session, id));
        Ok(())
    }
}

/// Interpret 308 as resumable progress only, never as a redirect.
fn offset(reply: Reply, total: usize) -> Result<usize> {
    if matches!(reply.status().as_u16(), 200 | 201) {
        return Ok(total);
    }
    if reply.status().as_u16() != 308 {
        return Err("remote_unavailable");
    }
    header(&reply, "range")?
        .strip_prefix("bytes=0-")
        .and_then(|s| s.parse::<usize>().ok())
        .and_then(|n| n.checked_add(1))
        .filter(|n| *n <= total)
        .ok_or("remote_incomplete")
}

/// A stale credential can never redirect a new upload to an earlier file.
pub(super) fn upload_key(namespace: &str, id: &str) -> String {
    format!(
        "upload-{}",
        super::digest(format!("{namespace}\0{id}").as_bytes())
    )
}
