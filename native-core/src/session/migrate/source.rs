//! Bound a read-only folder selection and retain exactly the bytes that were fingerprinted.
use super::{INVALID, Result, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::Path,
};

/// Distinguish unsafe selections from a stale or malformed review.
pub(super) const UNSAFE: &str = "migration_unsafe";
/// Aggregate cap on source bytes held by a pending review.
const MAX: usize = 64 << 20;
/// All references resolve against these exact relative names, never a caller-provided path.
pub(super) type Tree = BTreeMap<String, Vec<u8>>;

/// Open only an ordinary file within the selected canonical folder.
fn bytes(root: &Path, path: &Path, remaining: &mut usize) -> Result<Vec<u8>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(
            (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32,
        );
    }
    let file = options.open(path).map_err(|_| UNSAFE)?;
    if !file.metadata().map_err(|_| UNSAFE)?.is_file()
        || !path.canonicalize().map_err(|_| UNSAFE)?.starts_with(root)
    {
        return Err(UNSAFE);
    }
    let mut output = Vec::new();
    file.take((*remaining + 1) as u64)
        .read_to_end(&mut output)
        .map_err(|_| UNSAFE)?;
    *remaining = remaining.checked_sub(output.len()).ok_or(UNSAFE)?;
    Ok(output)
}

/// Reject links, ambiguous separators, external references and incomplete SQLite transactions.
pub(super) fn safe(key: &str) -> bool {
    !key.contains(['\\', ':'])
        && !key.chars().any(char::is_control)
        && key.split('/').all(|c| !matches!(c, "" | "." | ".."))
}

/// Collect a finite tree with stable portable keys. Never open SQLite on the source.
pub(super) fn read(root: &Path) -> Result<Tree> {
    let mut remaining = MAX;
    let mut pending = vec![root.to_owned()];
    let mut files = Tree::new();
    let mut entries = 0;
    while let Some(dir) = pending.pop() {
        if dir.canonicalize().map_err(|_| UNSAFE)? != dir {
            return Err(UNSAFE);
        }
        for entry in fs::read_dir(dir).map_err(|_| UNSAFE)? {
            entries += 1;
            let file = entry.map_err(|_| UNSAFE)?;
            let path = file.path();
            let relative = path.strip_prefix(root).map_err(|_| UNSAFE)?;
            let name = relative
                .to_str()
                .ok_or(UNSAFE)?
                .replace(std::path::MAIN_SEPARATOR, "/");
            if entries > 8192
                || relative.components().count() > 16
                || !safe(&name)
                || name.len() > 1024
            {
                return Err(UNSAFE);
            }
            let kind = file.file_type().map_err(|_| UNSAFE)?;
            if kind.is_dir() {
                pending.push(path)
            } else if kind.is_file() {
                files.insert(name, bytes(root, &path, &mut remaining)?);
            } else {
                return Err(UNSAFE);
            }
        }
    }
    Ok(files)
}

/// Frame names and file bytes independently so boundaries cannot be reinterpreted.
pub(super) fn fingerprint(tree: &Tree) -> String {
    let mut hash = Sha256::new();
    for (name, data) in tree {
        for item in [name.as_bytes(), data] {
            hash.update((item.len() as u64).to_be_bytes());
            hash.update(item);
        }
    }
    format!("{:x}", hash.finalize())
}

/// Save originals under a fresh, private destination and verify before allowing publication.
pub(super) fn protect(files: &Tree, folder: &Path) -> Result<()> {
    for (name, data) in files {
        let path = folder.join(name);
        fs::create_dir_all(path.parent().ok_or(UNSAFE)?).map_err(|_| UNSAFE)?;
        let mut file = fs::File::create_new(path).map_err(|_| UNSAFE)?;
        file.write_all(data)
            .and_then(|_| file.sync_all())
            .map_err(|_| UNSAFE)?;
    }
    if &read(folder)? != files {
        return Err(UNSAFE);
    }
    Ok(())
}

/// Canonical location for the generated SQLite task catalogue.
pub(super) const SQL: &str = "Daymark/tasks.sqlite";
/// Reject uncheckpointed catalogues and run a fixed projection against an isolated copy.
pub(super) fn sqlite(root: &Path, tree: &Tree) -> Result<Vec<Value>> {
    if ["-wal", "-shm", "-journal"]
        .iter()
        .any(|tail| tree.contains_key(&format!("{SQL}{tail}")))
    {
        return Err(UNSAFE);
    }
    let data = tree.get(SQL).ok_or(INVALID)?;
    let temp = std::env::temp_dir().canonicalize().map_err(|_| UNSAFE)?;
    if temp.starts_with(root) {
        return Err(UNSAFE);
    }
    let mut stage = tempfile::NamedTempFile::new_in(temp).map_err(|_| UNSAFE)?;
    stage.write_all(data).map_err(|_| UNSAFE)?;
    let db = crate::storage::open_db(stage.path(), false).map_err(|_| INVALID)?;
    let ordinary:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_list WHERE name='tasks' AND type='table') AND NOT EXISTS(SELECT 1 FROM pragma_table_xinfo('tasks') WHERE hidden<>0)",[],|row|row.get(0)).map_err(|_|INVALID)?;
    if !ordinary {
        return Err(INVALID);
    }
    let mut query = db
        .prepare("SELECT path,block,title,status,due,planned,parent FROM tasks NOT INDEXED")
        .map_err(|_| INVALID)?;
    let rows=query.query_map([],|r|{
        let get=|i|r.get::<_,Option<String>>(i);
        Ok(serde_json::json!({"path":get(0)?,"block":get(1)?,"title":get(2)?,"status":get(3)?,"due":get(4)?,"planned":get(5)?,"parent":get(6)?}))
    }).map_err(|_|INVALID)?;
    let mut tasks = Vec::new();
    for row in rows {
        if tasks.len() >= 20000 {
            return Err(INVALID);
        }
        tasks.push(row.map_err(|_| INVALID)?);
    }
    Ok(tasks)
}
