//! `git write-tree` for a checkpoint's throwaway index, so a turn starts one git process fewer.
//! Anything unusual (a merge in progress, an intent-to-add entry, a format it does not know) is refused,
//! and Helm then runs the real command.

use memchr::memchr;
use rayon::prelude::*;
use sha1::{Digest, Sha1};
use std::fs;
use std::path::Path;

pub(crate) struct Entry {
    pub(crate) path: Vec<u8>,
    pub(crate) mode: u32,
    pub(crate) oid: [u8; 20],
    /// The stat data git keeps to skip re-reading a file (ctime, mtime: seconds and nanoseconds).
    pub(crate) ctime: (u32, u32),
    pub(crate) mtime: (u32, u32),
    pub(crate) dev: u32,
    pub(crate) ino: u32,
    pub(crate) uid: u32,
    pub(crate) gid: u32,
    pub(crate) size: u32,
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    let s = b.get(at..at + 4)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn be16(b: &[u8], at: usize) -> Option<u16> {
    let s = b.get(at..at + 2)?;
    Some(u16::from_be_bytes([s[0], s[1]]))
}

/// git's index format, versions 2 to 4, for repositories using SHA-1.
pub(crate) fn read_index(b: &[u8]) -> Result<Vec<Entry>, String> {
    if b.get(..4) != Some(b"DIRC") {
        return Err("not an index".into());
    }
    let version = be32(b, 4).ok_or("short index")?;
    if !(2..=4).contains(&version) {
        return Err(format!("index version {version}"));
    }
    let count = be32(b, 8).ok_or("short index")? as usize;
    let mut entries = Vec::with_capacity(count);
    let mut pos = 12;
    let mut previous: Vec<u8> = Vec::new();
    for _ in 0..count {
        let start = pos;
        let stat = |at: usize| be32(b, start + at).ok_or("short index");
        let (ctime, mtime) = ((stat(0)?, stat(4)?), (stat(8)?, stat(12)?));
        let (dev, ino, mode, uid, gid, size) = (stat(16)?, stat(20)?, stat(24)?, stat(28)?, stat(32)?, stat(36)?);
        let mut oid = [0u8; 20];
        oid.copy_from_slice(b.get(start + 40..start + 60).ok_or("short index")?);
        let flags = be16(b, start + 60).ok_or("short index")?;
        if flags & 0x3000 != 0 {
            return Err("unmerged entry".into());
        }
        pos = start + 62;
        if flags & 0x4000 != 0 {
            let extended = be16(b, pos).ok_or("short index")?;
            // Intent-to-add entries are left out of a tree, and only git knows their rules.
            if extended & 0x2000 != 0 {
                return Err("intent-to-add entry".into());
            }
            pos += 2;
        }
        let path = if version == 4 {
            let (mut strip, mut shift_byte) = (0usize, *b.get(pos).ok_or("short index")?);
            pos += 1;
            strip |= (shift_byte & 0x7f) as usize;
            while shift_byte & 0x80 != 0 {
                shift_byte = *b.get(pos).ok_or("short index")?;
                pos += 1;
                strip = ((strip + 1) << 7) | (shift_byte & 0x7f) as usize;
            }
            let end = pos + memchr(0, b.get(pos..).ok_or("short index")?).ok_or("short index")?;
            let keep = previous.len().checked_sub(strip).ok_or("bad index prefix")?;
            let mut p = previous[..keep].to_vec();
            p.extend_from_slice(&b[pos..end]);
            pos = end + 1;
            previous.clone_from(&p);
            p
        } else {
            let end = pos + memchr(0, b.get(pos..).ok_or("short index")?).ok_or("short index")?;
            let p = b[pos..end].to_vec();
            // Entries are padded with NULs to a multiple of 8 bytes.
            pos = start + ((end - start + 8) & !7);
            p
        };
        if entries.last().is_some_and(|e: &Entry| e.path >= path) {
            return Err("index is not sorted".into());
        }
        entries.push(Entry { path, mode, oid, ctime, mtime, dev, ino, uid, gid, size });
    }
    Ok(entries)
}

/// A git object ready to be stored: its id and its full bytes (header included).
pub(crate) struct Tree {
    pub(crate) oid: [u8; 20],
    pub(crate) object: Vec<u8>,
}

pub(crate) fn hash_object(kind: &str, body: &[u8]) -> Tree {
    let mut object = format!("{kind} {}\0", body.len()).into_bytes();
    object.extend_from_slice(body);
    let mut oid = [0u8; 20];
    oid.copy_from_slice(&Sha1::digest(&object));
    Tree { oid, object }
}

/// The tree for a sorted run of entries sharing `depth` bytes of path; every subtree lands in `out`.
pub(crate) fn build(entries: &[Entry], depth: usize, out: &mut Vec<Tree>) -> [u8; 20] {
    let mut body = Vec::new();
    let mut i = 0;
    while i < entries.len() {
        let e = &entries[i];
        let rest = &e.path[depth..];
        match memchr(b'/', rest) {
            None => {
                body.extend_from_slice(format!("{:o} ", e.mode).as_bytes());
                body.extend_from_slice(rest);
                body.push(0);
                body.extend_from_slice(&e.oid);
                i += 1;
            }
            Some(n) => {
                let prefix = &e.path[..depth + n + 1];
                let run = entries[i..].partition_point(|x| x.path.starts_with(prefix) || x.path.as_slice() < prefix);
                let child = build(&entries[i..i + run], depth + n + 1, out);
                body.extend_from_slice(b"40000 ");
                body.extend_from_slice(&rest[..n]);
                body.push(0);
                body.extend_from_slice(&child);
                i += run;
            }
        }
    }
    let tree = hash_object("tree", &body);
    let oid = tree.oid;
    out.push(tree);
    oid
}

pub(crate) fn hex(oid: &[u8]) -> String {
    oid.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn store(objects: &Path, tree: &Tree) -> Result<(), String> {
    let name = hex(&tree.oid);
    let dir = objects.join(&name[..2]);
    let file = dir.join(&name[2..]);
    if file.exists() {
        return Ok(());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("tmp_obj_{}_{}", std::process::id(), &name[2..12]));
    fs::write(&tmp, miniz_oxide::deflate::compress_to_vec_zlib(&tree.object, 1)).map_err(|e| e.to_string())?;
    if fs::rename(&tmp, &file).is_err() {
        // Another process wrote the same object first, which is just as good.
        let _ = fs::remove_file(&tmp);
        if !file.exists() {
            return Err("could not store a tree".into());
        }
    }
    Ok(())
}

/// git-write-tree INDEX OBJECTS_DIR: prints the tree's id.
pub fn write_tree(args: &[String]) -> Result<Vec<u8>, String> {
    let index = fs::read(args.first().ok_or("git-write-tree needs an index")?).map_err(|e| e.to_string())?;
    let objects = Path::new(args.get(1).ok_or("git-write-tree needs an objects folder")?);
    let entries = read_index(&index)?;
    let mut trees = Vec::new();
    let root = build(&entries, 0, &mut trees);
    trees.par_iter().try_for_each(|t| store(objects, t))?;
    Ok(format!("{}\n", hex(&root)).into_bytes())
}
