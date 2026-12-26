//! A save point's photo of the chat folder, as a git tree, without `git add`.
//!
//!   helm-tools git-snapshot ROOT SPEC OBJECTS KEPT_INDEX [--git PATH] [--ignorecase]
//!
//! What `git add -A -- SPEC` on Helm's kept index gives, done the fast way: the folder is walked
//! on every core with git's ignore rules; a file whose size and time the kept index already knows
//! keeps its blob id; only the files that changed are hashed, by git itself (`hash-object -w
//! --stdin-paths`, so line-ending and other filters come out exactly as git's would); the kept
//! index is written back for next time and the tree is built here. Prints the tree id.
//!
//! The kept index (.git/helm-index) is git's own format, so if this tool is missing or refuses
//! (a merge in progress, an index it does not know) Helm runs the real `git add` on the same file.

use crate::gitobj::{build, hash_object, hex, read_index, store, Entry, Tree};
use ignore::{WalkBuilder, WalkState};
use rayon::prelude::*;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const MODE_FILE: u32 = 0o100644;
const MODE_EXEC: u32 = 0o100755;
#[cfg_attr(not(unix), allow(dead_code))]
const MODE_LINK: u32 = 0o120000;
const MODE_GITLINK: u32 = 0o160000;

/// One thing found on disk under the folder.
struct Found {
    rel: Vec<u8>,
    mode: u32,
    size: u64,
    ctime: (u32, u32),
    mtime: (u32, u32),
    dev: u32,
    ino: u32,
    uid: u32,
    gid: u32,
    /// A symlink's target, a nested repo's HEAD id; a regular file has neither.
    link: Option<Vec<u8>>,
    gitlink: Option<[u8; 20]>,
}

fn secs(t: std::io::Result<SystemTime>) -> (u32, u32) {
    match t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()) {
        Some(d) => (d.as_secs() as u32, d.subsec_nanos()),
        None => (0, 0),
    }
}

#[cfg(unix)]
fn stat_of(m: &fs::Metadata) -> (u32, u32, u32, u32, (u32, u32)) {
    use std::os::unix::fs::MetadataExt;
    (m.dev() as u32, m.ino() as u32, m.uid(), m.gid(), (m.ctime() as u32, m.ctime_nsec() as u32))
}

#[cfg(not(unix))]
fn stat_of(m: &fs::Metadata) -> (u32, u32, u32, u32, (u32, u32)) {
    // Git for Windows keeps zeros for dev, ino, uid and gid, and its "ctime" is the creation time: the same
    // numbers here, so git's own `add` on this index (the fallback) trusts the entries instead of re-reading them.
    (0, 0, 0, 0, secs(m.created()))
}

#[cfg(unix)]
fn file_mode(m: &fs::Metadata, _tracked: Option<u32>) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    if m.permissions().mode() & 0o111 != 0 {
        MODE_EXEC
    } else {
        MODE_FILE
    }
}

#[cfg(not(unix))]
fn file_mode(_m: &fs::Metadata, tracked: Option<u32>) -> u32 {
    // No executable bit on Windows: a tracked file keeps the mode git knows, a new one is plain.
    match tracked {
        Some(MODE_EXEC) => MODE_EXEC,
        _ => MODE_FILE,
    }
}

#[cfg(unix)]
fn path_bytes(p: &Path) -> Vec<u8> {
    use std::os::unix::ffi::OsStrExt;
    p.as_os_str().as_bytes().to_vec()
}

#[cfg(not(unix))]
fn path_bytes(p: &Path) -> Vec<u8> {
    p.to_string_lossy().replace('\\', "/").into_bytes()
}

/// The path inside the repo, with forward slashes, as git writes it.
fn rel_bytes(root: &Path, p: &Path) -> Option<Vec<u8>> {
    let rel = p.strip_prefix(root).ok()?;
    let mut out = Vec::new();
    for c in rel.components() {
        if !out.is_empty() {
            out.push(b'/');
        }
        out.extend_from_slice(&path_bytes(c.as_ref()));
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// A nested repository's HEAD commit (what `git add` records for an embedded repo), if it has one.
fn nested_head(dir: &Path) -> Option<[u8; 20]> {
    let dot = dir.join(".git");
    let git_dir = if dot.is_dir() {
        dot
    } else {
        let text = fs::read_to_string(&dot).ok()?;
        let rest = text.trim().strip_prefix("gitdir:")?.trim();
        let p = Path::new(rest);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            dir.join(p)
        }
    };
    let head = fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let head = head.trim();
    let id = if let Some(r) = head.strip_prefix("ref:") {
        let name = r.trim();
        // The loose ref, then packed-refs (the common dir of a worktree holds both).
        let common = fs::read_to_string(git_dir.join("commondir")).ok().map(|c| git_dir.join(c.trim())).unwrap_or(git_dir.clone());
        match fs::read_to_string(common.join(name)).ok().or_else(|| fs::read_to_string(git_dir.join(name)).ok()) {
            Some(s) => s.trim().to_string(),
            None => {
                let packed = fs::read_to_string(common.join("packed-refs")).ok()?;
                packed.lines().find_map(|l| l.strip_suffix(name).map(|h| h.trim().to_string()))?
            }
        }
    } else {
        head.to_string()
    };
    parse_oid(&id)
}

fn parse_oid(s: &str) -> Option<[u8; 20]> {
    let s = s.trim();
    if s.len() != 40 {
        return None;
    }
    let mut out = [0u8; 20];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

fn found_of(root: &Path, p: &Path, m: &fs::Metadata, tracked: Option<u32>) -> Option<Found> {
    let rel = rel_bytes(root, p)?;
    let (dev, ino, uid, gid, ctime) = stat_of(m);
    let mtime = secs(m.modified());
    if m.file_type().is_symlink() {
        #[cfg(unix)]
        {
            let target = fs::read_link(p).ok()?;
            return Some(Found { rel, mode: MODE_LINK, size: m.len(), ctime, mtime, dev, ino, uid, gid, link: Some(path_bytes(&target)), gitlink: None });
        }
        #[cfg(not(unix))]
        {
            // Git for Windows reads through a symlink unless core.symlinks is on (it is off by default).
            let real = fs::metadata(p).ok()?;
            if !real.is_file() {
                return None;
            }
            return Some(Found { rel, mode: file_mode(&real, tracked), size: real.len(), ctime, mtime: secs(real.modified()), dev, ino, uid, gid, link: None, gitlink: None });
        }
    }
    if !m.is_file() {
        return None;
    }
    Some(Found { rel, mode: file_mode(m, tracked), size: m.len(), ctime, mtime, dev, ino, uid, gid, link: None, gitlink: None })
}

/// Everything under `start` that git would add: not ignored, not inside a nested repo (that one becomes a gitlink).
fn walk(root: &Path, start: &Path, ignorecase: bool, tracked: &HashMap<Vec<u8>, u32>) -> Result<Vec<Found>, String> {
    let nested: Arc<Mutex<Vec<PathBuf>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_nested = nested.clone();
    let mut b = WalkBuilder::new(start);
    b.hidden(false).parents(true).ignore(false).git_ignore(true).git_global(true).git_exclude(true).require_git(true).follow_links(false).same_file_system(false).ignore_case_insensitive(ignorecase);
    // Folder listing is disk work: past 8 threads it only gets slower (measured on a 16-thread Windows PC: 61 ms at 8,
    // 85 at 16, 97 at 32 for 10,000 files). HELM_SNAPSHOT_THREADS overrides it.
    let threads = std::env::var("HELM_SNAPSHOT_THREADS").ok().and_then(|s| s.parse().ok()).unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4));
    b.threads(threads);
    b.filter_entry(move |e| {
        if e.file_name() == ".git" {
            return false;
        }
        if e.depth() > 0 && e.file_type().is_some_and(|t| t.is_dir()) && e.path().join(".git").exists() {
            seen_nested.lock().unwrap().push(e.path().to_path_buf());
            return false;
        }
        true
    });
    let (tx, rx) = mpsc::channel::<Found>();
    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    b.build_parallel().run(|| {
        let tx = tx.clone();
        let errors = errors.clone();
        Box::new(move |res| {
            match res {
                Ok(e) => {
                    if e.depth() == 0 {
                        return WalkState::Continue;
                    }
                    let Some(ft) = e.file_type() else { return WalkState::Continue };
                    if ft.is_dir() {
                        return WalkState::Continue;
                    }
                    if let Ok(m) = e.metadata() {
                        let known = rel_bytes(root, e.path()).and_then(|r| tracked.get(&r).copied());
                        if let Some(f) = found_of(root, e.path(), &m, known) {
                            let _ = tx.send(f);
                        }
                    }
                }
                Err(err) => {
                    // A folder that vanished mid-walk is not news; anything else is.
                    if !err.to_string().contains("os error 2") && !err.to_string().contains("os error 3") {
                        errors.lock().unwrap().push(err.to_string());
                    }
                }
            }
            WalkState::Continue
        })
    });
    drop(tx);
    let mut out: Vec<Found> = rx.into_iter().collect();
    if let Some(first) = errors.lock().unwrap().first() {
        return Err(first.clone());
    }
    for dir in nested.lock().unwrap().iter() {
        if let (Some(rel), Some(head)) = (rel_bytes(root, dir), nested_head(dir)) {
            let m = fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
            let (dev, ino, uid, gid, ctime) = stat_of(&m);
            out.push(Found { rel, mode: MODE_GITLINK, size: 0, ctime, mtime: secs(m.modified()), dev, ino, uid, gid, link: None, gitlink: Some(head) });
        }
    }
    Ok(out)
}

fn under(spec: &[u8], path: &[u8]) -> bool {
    spec == b"." || (path.starts_with(spec) && path.get(spec.len()) == Some(&b'/'))
}

/// `git hash-object -w --stdin-paths` for these paths (relative to root): their blob ids, in order.
fn hash_with_git(git: &str, root: &Path, paths: &[&[u8]]) -> Result<Vec<[u8; 20]>, String> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut cmd = Command::new(git);
    cmd.args(["-c", "core.quotepath=off", "hash-object", "-w", "--stdin-paths"]).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for k in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY"] {
        cmd.env_remove(k);
    }
    cmd.env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not run git: {e}"))?;
    let mut input = Vec::new();
    for p in paths {
        if p.contains(&b'\n') {
            return Err("a file name with a newline in it".into());
        }
        input.extend_from_slice(p);
        input.push(b'\n');
    }
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let writer = std::thread::spawn(move || stdin.write_all(&input));
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let _ = writer.join();
    if !out.status.success() {
        return Err(format!("git hash-object failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let ids: Vec<[u8; 20]> = text.lines().filter_map(parse_oid).collect();
    if ids.len() != paths.len() {
        return Err(format!("git hash-object gave {} ids for {} files", ids.len(), paths.len()));
    }
    Ok(ids)
}

/// git's index, version 2, with a trailing SHA-1. Entries must be sorted by path.
fn write_index(file: &Path, entries: &[Entry]) -> Result<(), String> {
    let mut b = Vec::with_capacity(entries.len() * 96 + 32);
    b.extend_from_slice(b"DIRC");
    b.extend_from_slice(&2u32.to_be_bytes());
    b.extend_from_slice(&(entries.len() as u32).to_be_bytes());
    for e in entries {
        let start = b.len();
        for v in [e.ctime.0, e.ctime.1, e.mtime.0, e.mtime.1, e.dev, e.ino, e.mode, e.uid, e.gid, e.size] {
            b.extend_from_slice(&v.to_be_bytes());
        }
        b.extend_from_slice(&e.oid);
        b.extend_from_slice(&(e.path.len().min(0xFFF) as u16).to_be_bytes());
        b.extend_from_slice(&e.path);
        b.push(0);
        while (b.len() - start) % 8 != 0 {
            b.push(0);
        }
    }
    let sum = Sha1::digest(&b);
    b.extend_from_slice(&sum);
    let tmp = file.with_extension(format!("helm{}.tmp", std::process::id()));
    fs::write(&tmp, &b).map_err(|e| e.to_string())?;
    fs::rename(&tmp, file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub fn snapshot(args: &[String]) -> Result<Vec<u8>, String> {
    let mut plain = Vec::new();
    let mut git = "git".to_string();
    let mut ignorecase = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--git" => {
                git = args.get(i + 1).ok_or("--git needs a path")?.clone();
                i += 2;
            }
            "--ignorecase" => {
                ignorecase = true;
                i += 1;
            }
            a => {
                plain.push(a.to_string());
                i += 1;
            }
        }
    }
    let [root, spec, objects, kept] = plain.as_slice() else { return Err("git-snapshot ROOT SPEC OBJECTS KEPT_INDEX".into()) };
    let root = Path::new(root);
    let objects = Path::new(objects);
    let kept_path = Path::new(kept);
    // HELM_SNAPSHOT_TIMES=1: how long each part took, on stderr.
    let times = std::env::var_os("HELM_SNAPSHOT_TIMES").is_some();
    let t0 = std::time::Instant::now();
    let lap = |what: &str| {
        if times {
            eprintln!("{what}: {} ms", t0.elapsed().as_millis());
        }
    };
    let spec_bytes = spec.replace('\\', "/").trim_end_matches('/').to_string().into_bytes();
    let start = if spec_bytes == b"." { root.to_path_buf() } else { root.join(spec) };
    if !start.is_dir() {
        return Err("the folder is gone".into());
    }

    // What the kept index knows: a file unchanged since then keeps its id without being read.
    let (known, index_secs): (Vec<Entry>, u32) = match fs::read(kept_path) {
        Ok(bytes) => (read_index(&bytes)?, secs(fs::metadata(kept_path).and_then(|m| m.modified())).0),
        Err(_) => (Vec::new(), 0),
    };
    let mut by_path: HashMap<Vec<u8>, Entry> = known.into_iter().map(|e| (e.path.clone(), e)).collect();
    let tracked: HashMap<Vec<u8>, u32> = by_path.iter().map(|(p, e)| (p.clone(), e.mode)).collect();

    lap("index read");
    let mut found = walk(root, &start, ignorecase, &tracked)?;
    lap(&format!("walk ({} files)", found.len()));
    // A file the index lists stays in the photo while it is on disk, ignored or not (git add -A keeps it too).
    let mut seen: std::collections::HashSet<Vec<u8>> = found.iter().map(|f| f.rel.clone()).collect();
    for (p, e) in by_path.iter() {
        if !under(&spec_bytes, p) || seen.contains(p) || e.mode == MODE_GITLINK {
            continue;
        }
        let full = root.join(String::from_utf8_lossy(p).as_ref());
        if let Ok(m) = fs::symlink_metadata(&full) {
            if let Some(f) = found_of(root, &full, &m, Some(e.mode)) {
                seen.insert(f.rel.clone());
                found.push(f);
            }
        }
    }

    // Unchanged = same size and time as the index knows, and older than the index itself (git's racy rule).
    let mut need: Vec<usize> = Vec::new();
    let mut entries: Vec<Entry> = Vec::with_capacity(found.len() + 16);
    let mut symlinks: Vec<Tree> = Vec::new();
    for (i, f) in found.iter().enumerate() {
        let old = by_path.remove(&f.rel);
        let oid = if let Some(head) = f.gitlink {
            Some(head)
        } else if let Some(target) = &f.link {
            let blob = hash_object("blob", target);
            let oid = blob.oid;
            symlinks.push(blob);
            Some(oid)
        } else {
            // Git's own index keeps whole seconds on the Mac and on Windows (nanoseconds only where it was built with
            // USE_NSEC), so a zero there is "unknown", not "midnight sharp".
            let same_time = |o: &Entry| o.mtime.0 == f.mtime.0 && (o.mtime.1 == 0 || o.mtime.1 == f.mtime.1);
            match old {
                Some(o) if same_time(&o) && u64::from(o.size) == f.size && (o.mode == f.mode || cfg!(not(unix))) && f.mtime.0 < index_secs => Some(o.oid),
                _ => None,
            }
        };
        if oid.is_none() {
            need.push(i);
        }
        entries.push(Entry { path: f.rel.clone(), mode: f.mode, oid: oid.unwrap_or([0; 20]), ctime: f.ctime, mtime: f.mtime, dev: f.dev, ino: f.ino, uid: f.uid, gid: f.gid, size: f.size as u32 });
    }
    // Index entries outside the chat's folder are not its business: they stay as they were.
    for (p, e) in by_path.into_iter() {
        if !under(&spec_bytes, &p) {
            entries.push(e);
        }
    }

    let paths: Vec<&[u8]> = need.iter().map(|&i| found[i].rel.as_slice()).collect();
    let ids = hash_with_git(&git, root, &paths)?;
    for (k, &i) in need.iter().enumerate() {
        entries[i].oid = ids[k];
    }
    symlinks.par_iter().try_for_each(|b| store(objects, b))?;
    lap(&format!("hashed ({} files)", need.len()));

    entries.sort_by(|a, b| a.path.cmp(&b.path));
    entries.dedup_by(|a, b| a.path == b.path);
    write_index(kept_path, &entries)?;
    lap("index written");

    let mut trees = Vec::new();
    let tree = build(&entries, 0, &mut trees);
    // The same tree as last time (a photo after a turn that changed nothing, most peeks): every one of its
    // subtrees was stored then, so none of the thousands of "is it there yet" checks is needed.
    let marker = kept_path.with_extension("tree");
    let last = fs::read_to_string(&marker).ok().and_then(|s| parse_oid(&s));
    if last != Some(tree) {
        trees.par_iter().try_for_each(|t| store(objects, t))?;
        let _ = fs::write(&marker, format!("{}\n", hex(&tree)));
    }
    lap(&format!("trees ({})", trees.len()));
    Ok(format!("{}\n", hex(&tree)).into_bytes())
}
