//! Only the host chooses the trusted directory. Clients supply a single scene ID.
use super::*;
use std::{env, io::Read, path::PathBuf};

fn root() -> Result<PathBuf> {
    let path = PathBuf::from(env::var_os("AGENTIC3D_LIBRARY").ok_or("Project library disabled")?);
    if !path.is_absolute() || !path.is_dir() {
        return Err("AGENTIC3D_LIBRARY must be an absolute directory".into());
    }
    Ok(path)
}

pub(super) fn list(offset: usize) -> Result<Value> {
    const PAGE: usize = 24;
    let mut ids = Vec::new();
    for entry in fs::read_dir(root()?)? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")) {
            if scene::valid_name(id) && entry.file_type()?.is_file() {
                ids.push(id.to_owned());
            }
        }
    }
    ids.sort_unstable();
    let start = offset.min(ids.len());
    let end = (start + PAGE).min(ids.len());
    let mut result = json!({"projects":&ids[start..end]});
    if end < ids.len() {
        result["nextOffset"] = json!(end);
    }
    Ok(result)
}

pub(super) fn load(key: &Value) -> Result<(Value, String)> {
    let id = key
        .as_str()
        .filter(|s| scene::valid_name(s))
        .ok_or("Invalid library ID")?;
    let path = root()?.join(format!("{id}.json"));
    let meta = path.symlink_metadata()?;
    if !meta.is_file() || meta.len() > MAX_SOURCE as u64 {
        return Err("Expected regular library project up to 32 MB".into());
    }
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.read(true).open(path)?;
    if !file.metadata()?.is_file() {
        return Err("Expected regular library file".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_SOURCE as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_SOURCE {
        return Err("Scene exceeds 32 MB".into());
    }
    let mut value: Value = serde_json::from_slice(&bytes)?;
    scene::normalize(&mut value)?;
    if !value.is_object() {
        return Err("Expected library scene object".into());
    }
    Ok((value, format!("{:x}", Sha256::digest(bytes))))
}

pub(super) fn import(spec: &Value) -> Result<Value> {
    if spec
        .as_object()
        .unwrap()
        .keys()
        .any(|k| !matches!(k.as_str(), "library" | "sha256" | "changes"))
    {
        return Err("Expected library, optional sha256 and changes only".into());
    }
    let (scene, sha) = load(&spec["library"])?;
    if spec.get("sha256").is_some_and(|v| v != &sha) {
        return Err("Library digest mismatch. Inspect again.".into());
    }
    match spec.get("changes") {
        Some(changes) => patch(scene, changes),
        None => Ok(scene),
    }
}
