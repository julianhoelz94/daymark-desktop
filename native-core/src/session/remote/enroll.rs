//! Probe or request browser consent only from the user's deliberate enrollment action.
use super::{
    Jobs,
    dav::{self, Dav},
    drive::Drive,
    oauth::{Client, Login},
    state::Target,
};
use crate::{Result, session::Choice};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

/// A single UTF-8 application password from a native choice. Do not retain the path.
fn password(path: &Path) -> Result<Zeroizing<String>> {
    if !path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 1024)
    {
        return Err("remote_auth");
    }
    let mut secret = Zeroizing::new(String::new());
    File::open(path)
        .map_err(|_| "remote_auth")?
        .take(1025)
        .read_to_string(&mut secret)
        .map_err(|_| "remote_auth")?;
    let value = secret.trim_end_matches(['\r', '\n']);
    if value.is_empty() || value.len() > 1024 || value.chars().any(char::is_control) {
        return Err("remote_auth");
    }
    Ok(Zeroizing::new(value.to_owned()))
}

impl Jobs {
    /// Changing accounts requires deliberate disconnection. Never migrate pending uploads.
    fn available(&mut self, dir: &Path) -> Result<()> {
        if self.busy(dir) || Target::load(dir)?.is_some() {
            return Err("remote_busy");
        }
        Ok(())
    }

    /// Probe before storing the password. A cancelled native chooser performs no request.
    pub(super) fn webdav(
        &mut self,
        dir: PathBuf,
        label: &str,
        endpoint: &str,
        user: String,
        choice: Choice<'_>,
    ) -> Result<Value> {
        self.available(&dir)?;
        let folder = dav::folder(endpoint)?;
        let secret = match choice {
            _ if user.is_empty() => Zeroizing::new(String::new()),
            Choice::File(path) => password(path)?,
            _ => return Ok(Value::Null),
        };
        self.start(dir, label, move |net, path| {
            let server = Dav::new(net.clone(), &folder, &user, &secret)?;
            let qualified = server.probe()?;
            net.check()?;
            Target::new(folder.clone(), folder, user, String::new(), qualified)?
                .install(path, &secret)
        })?;
        Ok(Value::Null)
    }

    /// The native controller opens the authorization URL and removes it before returning.
    pub(super) fn authorize(
        &mut self,
        dir: PathBuf,
        label: &str,
        folder: String,
        client: Client,
    ) -> Result<Value> {
        self.available(&dir)?;
        if folder.trim().is_empty() || folder.len() > 200 || folder.chars().any(char::is_control) {
            return Err("invalid_request");
        }
        let (login, url) = Login::start(client)?;
        self.start(dir.clone(), label, move |net, path| {
            let (token, refresh) = login.exchange(&net)?;
            let drive = Drive::new(net.clone(), token, String::new());
            let (principal, account) = drive.account()?;
            let id = drive.folder(&folder)?;
            net.check()?;
            Target::new(id, folder, account, principal, false)?.install(path, &refresh)
        })?;
        self.bind_browser(&dir, &url);
        Ok(json!({"authorizationUrl":url}))
    }
}
