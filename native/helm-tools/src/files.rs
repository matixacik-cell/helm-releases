//! File work the repo wiki used to do synchronously on Electron's main thread.
//! Which files to take and what the rules are stays in TypeScript; this does the disk work in parallel.

use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::Path;

fn stdin_bytes() -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    std::io::stdin().read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

fn stdin_json() -> Result<Value, String> {
    serde_json::from_slice(&stdin_bytes()?).map_err(|e| e.to_string())
}

fn to_bytes(v: &Value) -> Result<Vec<u8>, String> {
    serde_json::to_vec(v).map_err(|e| e.to_string())
}

/// `[size, binary]`, or null when it is not a file. Over `max` bytes the contents are not read.
/// A file that cannot be opened counts as binary, as in scanner.ts.
fn probe(path: &Path, max: u64) -> Value {
    let Ok(meta) = fs::metadata(path) else { return Value::Null };
    if !meta.is_file() {
        return Value::Null;
    }
    let size = meta.len();
    if size > max {
        return json!([size, false]);
    }
    let binary = match fs::File::open(path) {
        Ok(file) => {
            let mut head = Vec::with_capacity(8192);
            file.take(8192).read_to_end(&mut head).is_err() || head.contains(&0)
        }
        Err(_) => true,
    };
    json!([size, binary])
}

/// probe-files DIR MAX, with workspace-relative paths on stdin separated by NUL. Answers in the same order.
pub fn probe_files(args: &[String]) -> Result<Vec<u8>, String> {
    let dir = Path::new(args.first().ok_or("probe-files needs a folder")?);
    let max: u64 = args.get(1).and_then(|m| m.parse().ok()).ok_or("probe-files needs a size limit")?;
    let input = stdin_bytes()?;
    let text = String::from_utf8_lossy(&input);
    let paths: Vec<&str> = text.split('\0').filter(|p| !p.is_empty()).collect();
    let rows: Vec<Value> = paths.par_iter().map(|p| probe(&dir.join(p), max)).collect();
    to_bytes(&Value::Array(rows))
}

fn walk(root: &Path, rel: &str, skip: &HashSet<&str>, limit: usize, out: &mut Vec<String>) {
    if out.len() > limit {
        return;
    }
    let Ok(entries) = fs::read_dir(root.join(rel)) else { return };
    let mut names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    for name in names {
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        let Ok(meta) = fs::symlink_metadata(root.join(&path)) else { continue };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if skip.contains(name.as_str()) || (rel.is_empty() && name == ".helm") {
                continue;
            }
            walk(root, &path, skip, limit, out);
        } else if meta.is_file() {
            out.push(path);
        }
    }
}

/// walk-files DIR MAX_LIST SKIP,NAMES: the same order and cut-off as scanner.ts walk().
pub fn walk_files(args: &[String]) -> Result<Vec<u8>, String> {
    let dir = Path::new(args.first().ok_or("walk-files needs a folder")?);
    let limit: usize = args.get(1).and_then(|m| m.parse().ok()).ok_or("walk-files needs a limit")?;
    let skip: HashSet<&str> = args.get(2).map_or("", String::as_str).split(',').collect();
    let mut out = Vec::new();
    walk(dir, "", &skip, limit, &mut out);
    to_bytes(&json!(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probes_files() {
        let dir = std::env::temp_dir().join(format!("helm-probe-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("t"), b"hello").unwrap();
        fs::write(dir.join("b"), b"he\0llo").unwrap();
        assert_eq!(probe(&dir.join("t"), 100), json!([5, false]));
        assert_eq!(probe(&dir.join("b"), 100), json!([6, true]));
        assert_eq!(probe(&dir.join("t"), 2), json!([5, false]));
        assert_eq!(probe(&dir.join("missing"), 100), Value::Null);
        assert_eq!(probe(&dir, 100), Value::Null);
        fs::remove_dir_all(&dir).unwrap();
    }
}
