//! The shell guard's rules: a port of src/main/shell-guard/rules.ts and dialects.ts, decision for decision.
//!
//! Claude's hook judges a command here without waking Electron. Only `allow` and `refuse` are final; a
//! command that asks goes to Electron, which shows the card. Anything this reader cannot be sure it reads
//! as TypeScript would (`Unsure`) also goes to Electron, so this file can only ever be a shortcut.
//!
//! Regular expressions run on bytes without Unicode tables, which is what JavaScript's non-`u` mode
//! means for `\w`, `\d`, `\b` and `/i`. JavaScript's wider `\s` is spelled out in `WS`.
//! Keep the order of everything below the same as the TypeScript: tests compare the two (guard-eval).

use regex::bytes::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// This reader cannot promise the same answer as TypeScript: let Electron decide.
#[derive(Debug, PartialEq)]
pub struct Unsure(pub &'static str);
type R<T> = Result<T, Unsure>;

#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    Allow,
    Refuse(String),
    Ask { title: String, detail: String },
}
use Verdict::{Allow, Ask, Refuse};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Dialect {
    Posix,
    Ps,
    Cmd,
}
use Dialect::{Cmd, Posix, Ps};

/// The file system, as the rules see it. Tests replay what TypeScript was told.
pub trait Disk {
    fn read_file(&self, path: &str) -> Option<String>;
    /// None = the context has no realpath at all.
    fn realpath(&self, path: &str) -> Option<Result<String, ()>>;
}

#[derive(Clone)]
pub struct Ctx<'a> {
    pub cwd: String,
    pub workspace: String,
    pub home: String,
    pub temp_dirs: Vec<String>,
    pub windows: bool,
    pub cwd_unknown: bool,
    pub disk: &'a dyn Disk,
}

const REFUSE_INPUT: &str = "Tinihero does not send keystrokes or clicks from the shell. Use the computer tool instead: that way the user sees it, and Esc and the safety rules apply.";
const MARK: char = '\u{1}';
const SUBSHELL_OPEN: &str = "\u{1}subshell-open";
const SUBSHELL_CLOSE: &str = "\u{1}subshell-close";
/// JavaScript's recursion would throw long after this, and that means "no"; deeper than this is Electron's to answer.
const MAX_SCAN_DEPTH: u32 = 400;

/// JavaScript's `\s`, on UTF-8 bytes.
const WS: &str = r"(?:[\t\n\x0B\x0C\r ]|\xC2\xA0|\xE1\x9A\x80|\xE2\x80[\x80-\x8A\xA8\xA9\xAF]|\xE2\x81\x9F|\xE3\x80\x80|\xEF\xBB\xBF)";

macro_rules! rx {
    ($pattern:expr) => {{
        static CELL: OnceLock<Regex> = OnceLock::new();
        CELL.get_or_init(|| Regex::new(&$pattern).expect("guard pattern"))
    }};
}

fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// JavaScript's `.` stops at these; this regex engine only stops at \n.
fn has_line_end(s: &str) -> bool {
    s.contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(0, n)` counted the way JavaScript counts.
fn utf16_prefix(s: &str, n: usize) -> R<String> {
    let mut used = 0;
    let mut out = String::new();
    for c in s.chars() {
        let w = c.len_utf16();
        if used + w > n {
            // JavaScript would keep half of a surrogate pair here.
            if used < n {
                return Err(Unsure("cut through a surrogate pair"));
            }
            break;
        }
        used += w;
        out.push(c);
    }
    Ok(out)
}

fn at<'t>(v: &'t [String], i: usize) -> Option<&'t str> {
    v.get(i).map(String::as_str)
}

// ------------------------------------------------------------------ node:path posix

fn normalize_string(path: &str, allow_above_root: bool) -> String {
    let mut res = String::new();
    let mut last_segment_length: i64 = 0;
    let mut last_slash: i64 = -1;
    let mut dots: i64 = 0;
    let b = path.as_bytes();
    let n = b.len() as i64;
    let mut i: i64 = 0;
    while i <= n {
        let code = if i < n { b[i as usize] } else { b'/' };
        if code == b'/' {
            if last_slash == i - 1 || dots == 1 {
                // nothing
            } else if dots == 2 {
                if res.len() < 2 || last_segment_length != 2 || !res.ends_with("..") {
                    if res.len() > 2 {
                        match res.rfind('/') {
                            None => {
                                res.clear();
                                last_segment_length = 0;
                            }
                            Some(last) => {
                                res.truncate(last);
                                last_segment_length = res.len() as i64 - 1 - res.rfind('/').map_or(-1, |x| x as i64);
                            }
                        }
                        last_slash = i;
                        dots = 0;
                        i += 1;
                        continue;
                    } else if !res.is_empty() {
                        res.clear();
                        last_segment_length = 0;
                        last_slash = i;
                        dots = 0;
                        i += 1;
                        continue;
                    }
                }
                if allow_above_root {
                    res.push_str(if res.is_empty() { ".." } else { "/.." });
                    last_segment_length = 2;
                }
            } else {
                let piece = &path[(last_slash + 1) as usize..i as usize];
                if !res.is_empty() {
                    res.push('/');
                }
                res.push_str(piece);
                last_segment_length = i - last_slash - 1;
            }
            last_slash = i;
            dots = 0;
        } else if code == b'.' && dots != -1 {
            dots += 1;
        } else {
            dots = -1;
        }
        i += 1;
    }
    res
}

/// posix.resolve(from, to) for an absolute `from`.
fn resolve(from: &str, to: &str) -> R<String> {
    let joined = if to.starts_with('/') {
        to.to_string()
    } else if to.is_empty() {
        from.to_string()
    } else {
        format!("{from}/{to}")
    };
    if !joined.starts_with('/') {
        return Err(Unsure("a working folder that is not absolute"));
    }
    let n = normalize_string(&joined, false);
    Ok(format!("/{n}"))
}

fn normalize(path: &str) -> String {
    if path.is_empty() {
        return ".".to_string();
    }
    let absolute = path.starts_with('/');
    let trailing = path.ends_with('/');
    let mut p = normalize_string(path, !absolute);
    if p.is_empty() {
        if absolute {
            return "/".to_string();
        }
        return if trailing { "./".to_string() } else { ".".to_string() };
    }
    if trailing {
        p.push('/');
    }
    if absolute {
        format!("/{p}")
    } else {
        p
    }
}

fn join_paths(parts: &[String]) -> String {
    let joined = parts.iter().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join("/");
    if joined.is_empty() {
        ".".to_string()
    } else {
        normalize(&joined)
    }
}

fn dirname(path: &str) -> String {
    if path.is_empty() {
        return ".".to_string();
    }
    let b = path.as_bytes();
    let has_root = b[0] == b'/';
    let mut end: i64 = -1;
    let mut matched_slash = true;
    let mut i = b.len() as i64 - 1;
    while i >= 1 {
        if b[i as usize] == b'/' {
            if !matched_slash {
                end = i;
                break;
            }
        } else {
            matched_slash = false;
        }
        i -= 1;
    }
    if end == -1 {
        return if has_root { "/".to_string() } else { ".".to_string() };
    }
    if has_root && end == 1 {
        return "//".to_string();
    }
    path[..end as usize].to_string()
}

fn basename(path: &str) -> String {
    let b = path.as_bytes();
    let mut start = 0usize;
    let mut end: i64 = -1;
    let mut matched_slash = true;
    let mut i = b.len() as i64 - 1;
    while i >= 0 {
        if b[i as usize] == b'/' {
            if !matched_slash {
                start = i as usize + 1;
                break;
            }
        } else if end == -1 {
            matched_slash = false;
            end = i + 1;
        }
        i -= 1;
    }
    if end == -1 {
        String::new()
    } else {
        path[start..end as usize].to_string()
    }
}

// ------------------------------------------------------------------ dialects.ts: words and segments

#[derive(Clone, Default, Debug)]
pub struct Seg {
    pub argv: Vec<String>,
    from: Option<Vec<String>>,
    call: bool,
    computed: bool,
    opened_paren: bool,
}

#[derive(Default)]
struct SegBuilder {
    out: Vec<Seg>,
    cur: Vec<String>,
    piped: Option<Vec<String>>,
    word: String,
    has: bool,
    redirect: bool,
    call: bool,
    computed: bool,
    opened_paren: bool,
}

impl SegBuilder {
    fn end_word(&mut self) {
        if !self.has {
            return;
        }
        if self.redirect {
            self.redirect = false;
            self.word.clear();
        } else {
            self.cur.push(std::mem::take(&mut self.word));
        }
        self.has = false;
    }

    fn end_seg(&mut self, pipe: bool) {
        self.end_word();
        let mut made: Option<Vec<String>> = None;
        if !self.cur.is_empty() || self.computed {
            let seg = Seg { argv: self.cur.clone(), from: self.piped.take(), call: self.call, computed: self.computed, opened_paren: self.opened_paren };
            made = Some(seg.argv.clone());
            self.out.push(seg);
        }
        self.cur.clear();
        self.piped = if pipe { made } else { None };
        self.call = false;
        self.computed = false;
        self.opened_paren = false;
    }

    fn after_dot(&self) -> bool {
        let mut words: Vec<&str> = self.cur.iter().map(String::as_str).collect();
        if self.has {
            words.push(&self.word);
        }
        match words.as_slice() {
            [.., last] if *last != "." => false,
            [_] => true,
            [.., before, _] => before.ends_with('='),
            [] => false,
        }
    }

    fn at_command_start(&self) -> bool {
        !self.has && self.cur.is_empty()
    }

    fn drop_word(&mut self) {
        self.word.clear();
        self.has = false;
    }
}

fn chars_of(s: &str) -> Vec<char> {
    s.chars().collect()
}

fn text_of(s: &[char]) -> String {
    s.iter().collect()
}

fn index_of(s: &[char], needle: &[char], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= s.len() {
        return None;
    }
    let last = s.len().checked_sub(needle.len())?;
    (from..=last).find(|&i| s[i] == needle[0] && &s[i..i + needle.len()] == needle)
}

fn index_of_char(s: &[char], c: char, from: usize) -> Option<usize> {
    if from >= s.len() {
        return None;
    }
    s[from..].iter().position(|&x| x == c).map(|p| p + from)
}

fn slice(s: &[char], a: usize, b: usize) -> String {
    let b = b.min(s.len());
    if a >= b {
        String::new()
    } else {
        text_of(&s[a..b])
    }
}

/// /^[ \t]*\r?\n/ on text.slice(from, from + 78)
fn here_string_opens(s: &[char], from: usize) -> bool {
    let end = (from + 78).min(s.len());
    let mut i = from;
    while i < end && (s[i] == ' ' || s[i] == '\t') {
        i += 1;
    }
    if i < end && s[i] == '\r' {
        i += 1;
    }
    i < end && s[i] == '\n'
}

fn ps_segments(text: &str) -> Vec<Seg> {
    let s = chars_of(text);
    let n = s.len();
    let mut b = SegBuilder::default();
    let mut i = 0usize;
    while i < n {
        let c = s[i];
        let next = s.get(i + 1).copied();
        if c == '@' && (next == Some('\'') || next == Some('"')) && here_string_opens(&s, i + 2) {
            let closer = ['\n', next.unwrap(), '@'];
            let end = index_of(&s, &closer, i + 2);
            let stop = end.unwrap_or(n);
            let start = index_of_char(&s, '\n', i + 2).map_or(0, |x| x + 1);
            b.word.push_str(&slice(&s, start, stop));
            b.has = true;
            i = end.map_or(n, |e| e + 2) + 1;
            continue;
        }
        if c == '\'' {
            let mut j = i + 1;
            while j < n {
                if s[j] != '\'' {
                    b.word.push(s[j]);
                } else if s.get(j + 1) == Some(&'\'') {
                    b.word.push('\'');
                    j += 1;
                } else {
                    break;
                }
                j += 1;
            }
            b.has = true;
            i = j + 1;
            continue;
        }
        if c == '"' {
            let mut j = i + 1;
            while j < n {
                if s[j] == '`' && j + 1 < n {
                    j += 1;
                    b.word.push(s[j]);
                } else if s[j] == '"' && s.get(j + 1) == Some(&'"') {
                    b.word.push('"');
                    j += 1;
                } else if s[j] == '"' {
                    break;
                } else {
                    b.word.push(s[j]);
                }
                j += 1;
            }
            b.has = true;
            i = j + 1;
            continue;
        }
        if c == '`' {
            if next == Some('\n') || (next == Some('\r') && s.get(i + 2) == Some(&'\n')) {
                b.end_word();
            } else if let Some(x) = next {
                b.word.push(x);
                b.has = true;
            }
            i += if next == Some('\r') { 3 } else { 2 };
            continue;
        }
        if c == '#' && !b.has {
            match index_of_char(&s, '\n', i) {
                None => i = n + 1,
                Some(nl) => i = nl,
            }
            continue;
        }
        if c == '$' && next == Some('{') {
            let end = index_of_char(&s, '}', i);
            let stop = end.map_or(n, |e| e + 1);
            b.word.push_str(&slice(&s, i, stop));
            b.has = true;
            i = stop;
            continue;
        }
        if c == ' ' || c == '\t' || c == '\r' || c == ',' {
            b.end_word();
            i += 1;
            continue;
        }
        if c == '\n' || c == ';' {
            b.end_seg(false);
            i += 1;
            continue;
        }
        if c == '|' {
            if next == Some('|') {
                b.end_seg(false);
                i += 1;
            } else {
                b.end_seg(true);
            }
            i += 1;
            continue;
        }
        if c == '&' {
            if next == Some('&') {
                b.end_seg(false);
                i += 1;
            } else {
                b.end_seg(false);
                b.call = true;
            }
            i += 1;
            continue;
        }
        if c == '(' || c == ')' || c == '{' || c == '}' {
            if c == '(' && ((b.call && b.at_command_start()) || b.after_dot()) {
                b.computed = true;
            }
            if c == '(' {
                b.opened_paren = true;
            }
            if (c == '(' || c == '{') && (b.word == "$" || b.word == "@") {
                b.drop_word();
            }
            // endSeg clears openedParen and computed only after using them.
            b.end_seg(false);
            i += 1;
            continue;
        }
        if c == '>' || c == '<' {
            let single = b.word.chars().count() == 1 && b.word.chars().all(|x| x.is_ascii_digit() || x == '*');
            if single {
                b.drop_word();
            } else {
                b.end_word();
            }
            if next == Some('>') {
                i += 1;
            }
            if s.get(i + 1) == Some(&'&') {
                i += 2;
            } else {
                b.redirect = true;
            }
            i += 1;
            continue;
        }
        b.word.push(c);
        b.has = true;
        i += 1;
    }
    b.end_seg(false);
    b.out
}

fn cmd_segments(text: &str) -> Vec<Seg> {
    let s = chars_of(text);
    let n = s.len();
    let mut b = SegBuilder::default();
    let mut i = 0usize;
    while i < n {
        let c = s[i];
        let next = s.get(i + 1).copied();
        if c == '"' {
            let stop = index_of_char(&s, '"', i + 1).unwrap_or(n);
            b.word.push_str(&slice(&s, i + 1, stop));
            b.has = true;
            i = stop + 1;
            continue;
        }
        if c == '^' {
            if let Some(x) = next {
                if x != '\n' && x != '\r' {
                    b.word.push(x);
                    b.has = true;
                }
            }
            i += if next == Some('\r') { 3 } else { 2 };
            continue;
        }
        if c == ' ' || c == '\t' || c == '\r' {
            b.end_word();
            i += 1;
            continue;
        }
        if c == '\n' {
            b.end_seg(false);
            i += 1;
            continue;
        }
        if c == '|' {
            if next == Some('|') {
                b.end_seg(false);
                i += 1;
            } else {
                b.end_seg(true);
            }
            i += 1;
            continue;
        }
        if c == '&' {
            b.end_seg(false);
            if next == Some('&') {
                i += 1;
            }
            i += 1;
            continue;
        }
        if c == ')' || (c == '(' && !b.has) {
            b.end_seg(false);
            i += 1;
            continue;
        }
        if c == '>' || c == '<' {
            let single = b.word.chars().count() == 1 && b.word.chars().all(|x| x.is_ascii_digit());
            if single {
                b.drop_word();
            } else {
                b.end_word();
            }
            if next == Some('>') {
                i += 1;
            }
            if s.get(i + 1) == Some(&'&') {
                i += 2;
            } else {
                b.redirect = true;
            }
            i += 1;
            continue;
        }
        b.word.push(c);
        b.has = true;
        i += 1;
    }
    b.end_seg(false);
    b.out
}

/// PowerShell with what strings say removed, for scans that look for a method call.
fn ps_code_only(text: &str) -> String {
    let re = rx!(r#"(?s-u)`(.)|\$\{[^}]*\}|@'.*?'@|@".*?"@|'(?:[^']|'')*'|"(?:[^"`]|`.|"")*""#);
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut last = 0;
    // A multi-byte character after a backtick: the engine's `.` is one byte here, so take the whole character.
    let mut pos = 0;
    while pos <= bytes.len() {
        let Some(caps) = re.captures_at(bytes, pos) else { break };
        let m = caps.get(0).unwrap();
        out.extend_from_slice(&bytes[last..m.start()]);
        let matched = &bytes[m.start()..m.end()];
        let mut end = m.end();
        if let Some(escaped) = caps.get(1) {
            let lead = bytes[escaped.start()];
            let width = if lead < 0x80 { 1 } else if lead >= 0xF0 { 4 } else if lead >= 0xE0 { 3 } else { 2 };
            end = escaped.start() + width;
            out.extend_from_slice(&bytes[escaped.start()..end]);
        } else if matched.starts_with(b"${") {
            out.extend_from_slice(b"$v");
        } else {
            let s = String::from_utf8_lossy(matched);
            let trimmed = s.strip_prefix('@').unwrap_or(&s);
            let trimmed = trimmed.strip_prefix(['\'', '"']).unwrap_or(trimmed);
            let trimmed = trimmed.strip_suffix('@').unwrap_or(trimmed);
            let trimmed = if s.ends_with('@') { trimmed.strip_suffix(['\'', '"']).unwrap_or(trimmed) } else { trimmed.strip_suffix(['\'', '"']).unwrap_or(trimmed) };
            let inner = trimmed.replace('`', "");
            let lower = inner.to_ascii_lowercase();
            if lower == "invoke" || lower == "invokereturnasis" || lower == "create" {
                out.extend_from_slice(inner.as_bytes());
            } else {
                out.extend_from_slice(b"''");
            }
        }
        last = end;
        pos = if end == m.start() { end + 1 } else { end };
    }
    out.extend_from_slice(&bytes[last.min(bytes.len())..]);
    String::from_utf8_lossy(&out).into_owned()
}

struct Substituted {
    text: String,
    subs: Vec<String>,
}

fn sub_word(n: usize) -> String {
    format!("$HELM_SUB_{n}_")
}

/// Every placeholder number in a word, in order. A number too big to be real is no placeholder's.
fn sub_refs(word: &str) -> Vec<usize> {
    const HEAD: &str = "$HELM_SUB_";
    let mut out = Vec::new();
    let mut rest = 0;
    while let Some(p) = word[rest..].find(HEAD) {
        let start = rest + p + HEAD.len();
        let digits = word[start..].bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && word.as_bytes().get(start + digits) == Some(&b'_') {
            if let Ok(n) = word[start..start + digits].parse::<usize>() {
                out.push(n);
            }
            rest = start + digits + 1;
        } else {
            rest = rest + p + 1;
        }
    }
    out
}

fn close_paren(s: &[char], from: usize, esc: char, depth: u32) -> R<usize> {
    if depth > MAX_SCAN_DEPTH {
        return Err(Unsure("nested too deep"));
    }
    let mut level = 1;
    let mut i = from;
    while i < s.len() {
        let c = s[i];
        if c == esc {
            i += 1;
        } else if c == '\'' {
            match index_of_char(s, '\'', i + 1) {
                None => return Ok(s.len()),
                Some(end) => i = end,
            }
        } else if c == '"' {
            i = close_double(s, i + 1, esc, depth + 1)?;
        } else if c == '`' {
            i += 1;
            while i < s.len() && s[i] != '`' {
                i += if s[i] == '\\' { 2 } else { 1 };
            }
        } else if c == '(' {
            level += 1;
        } else if c == ')' {
            level -= 1;
            if level == 0 {
                return Ok(i);
            }
        }
        i += 1;
    }
    Ok(s.len())
}

fn close_double(s: &[char], from: usize, esc: char, depth: u32) -> R<usize> {
    if depth > MAX_SCAN_DEPTH {
        return Err(Unsure("nested too deep"));
    }
    let mut i = from;
    while i < s.len() {
        let c = s[i];
        if c == esc {
            i += 1;
        } else if c == '$' && s.get(i + 1) == Some(&'(') {
            i = close_paren(s, i + 2, esc, depth + 1)?;
        } else if c == '"' {
            return Ok(i);
        }
        i += 1;
    }
    Ok(s.len())
}

fn unescape_backticks(s: &str) -> String {
    let c = chars_of(s);
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\\' && matches!(c.get(i + 1), Some('`' | '$' | '\\')) {
            out.push(c[i + 1]);
            i += 2;
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

fn posix_substitutions(text: &str) -> R<Substituted> {
    let s = chars_of(text);
    let n = s.len();
    let mut subs: Vec<String> = Vec::new();
    let mut out = String::with_capacity(text.len());
    let mut in_double = false;
    let mut i = 0;
    while i < n {
        let c = s[i];
        let next = s.get(i + 1).copied();
        if c == '\\' && next.is_some() {
            out.push(c);
            out.push(next.unwrap());
            i += 2;
        } else if c == '\'' && !in_double {
            let stop = index_of_char(&s, '\'', i + 1).map_or(n, |e| e + 1);
            out.push_str(&slice(&s, i, stop));
            i = stop;
        } else if c == '"' {
            in_double = !in_double;
            out.push(c);
            i += 1;
        } else if c == '`' {
            let mut j = i + 1;
            while j < n && s[j] != '`' {
                j += if s[j] == '\\' { 2 } else { 1 };
            }
            subs.push(unescape_backticks(&slice(&s, i + 1, j)));
            out.push_str(&sub_word(subs.len() - 1));
            i = j + 1;
        } else if (c == '$' || ((c == '<' || c == '>') && !in_double)) && next == Some('(') {
            let end = close_paren(&s, i + 2, '\\', 0)?;
            subs.push(slice(&s, i + 2, end));
            out.push_str(&sub_word(subs.len() - 1));
            i = end + 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    Ok(Substituted { text: out, subs })
}

fn ps_subexpressions(text: &str) -> R<Substituted> {
    let s = chars_of(text);
    let n = s.len();
    let mut subs: Vec<String> = Vec::new();
    let mut out = String::with_capacity(text.len());
    let mut in_double = false;
    let mut i = 0;
    while i < n {
        let c = s[i];
        let next = s.get(i + 1).copied();
        if c == '`' && next.is_some() {
            out.push(c);
            out.push(next.unwrap());
            i += 2;
        } else if c == '@' && next == Some('\'') && !in_double {
            let stop = index_of(&s, &['\'', '@'], i + 2).map_or(n, |e| e + 2);
            out.push_str(&slice(&s, i, stop));
            i = stop;
        } else if c == '\'' && !in_double {
            let stop = index_of_char(&s, '\'', i + 1).map_or(n, |e| e + 1);
            out.push_str(&slice(&s, i, stop));
            i = stop;
        } else if c == '"' {
            in_double = !in_double;
            out.push(c);
            i += 1;
        } else if c == '$' && next == Some('(') {
            let end = close_paren(&s, i + 2, '`', 0)?;
            subs.push(slice(&s, i + 2, end));
            out.push_str(&sub_word(subs.len() - 1));
            i = end + 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    Ok(Substituted { text: out, subs })
}

/// /(?:^|[\s;&|])[A-Za-z_]\w*\+?=$/ on the last 80 UTF-16 units of `out`.
fn ends_with_array_assign(out: &str) -> bool {
    let mut tail: Vec<char> = Vec::new();
    let mut units = 0;
    for c in out.chars().rev() {
        units += c.len_utf16();
        if units > 80 {
            break;
        }
        tail.push(c);
    }
    tail.reverse();
    let mut i = tail.len();
    if i == 0 || tail[i - 1] != '=' {
        return false;
    }
    i -= 1;
    if i > 0 && tail[i - 1] == '+' {
        i -= 1;
    }
    let end = i;
    while i > 0 && (tail[i - 1].is_ascii_alphanumeric() || tail[i - 1] == '_') {
        i -= 1;
    }
    if i == end || tail[i].is_ascii_digit() {
        return false;
    }
    i == 0 || is_js_space(tail[i - 1]) || matches!(tail[i - 1], ';' | '&' | '|')
}

fn posix_groups(text: &str) -> R<String> {
    let s = chars_of(text);
    let n = s.len();
    let mut out = String::with_capacity(text.len() + 16);
    let mut in_double = false;
    let mut i = 0;
    while i < n {
        let c = s[i];
        let next = s.get(i + 1).copied();
        if c == '\\' && next.is_some() {
            out.push(c);
            out.push(next.unwrap());
            i += 2;
        } else if c == '\'' && !in_double {
            let stop = index_of_char(&s, '\'', i + 1).map_or(n, |e| e + 1);
            out.push_str(&slice(&s, i, stop));
            i = stop;
        } else if c == '"' {
            in_double = !in_double;
            out.push(c);
            i += 1;
        } else if c == '(' && !in_double && ends_with_array_assign(&out) {
            let end = close_paren(&s, i + 1, '\\', 0)?;
            out.push_str(&slice(&s, i, end + 1));
            i = end + 1;
        } else if (c == '(' || c == ')') && !in_double {
            out.push_str(" ; ");
            out.push_str(if c == '(' { SUBSHELL_OPEN } else { SUBSHELL_CLOSE });
            out.push_str(" ; ");
            i += 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    Ok(out)
}

fn ascii_letter_at(b: &[u8], i: usize) -> bool {
    b.get(i).is_some_and(u8::is_ascii_alphabetic)
}

/// One Windows path word -> /c/Users/me/x, or None when it cannot be placed.
pub fn canon_windows_path(word: &str, dialect: Dialect, cwd_drive: &str) -> Option<String> {
    let mut w = String::with_capacity(word.len());
    let mut prev_slash = false;
    for c in word.chars() {
        if c == '\\' {
            if !prev_slash {
                w.push('/');
            }
            prev_slash = true;
        } else {
            w.push(c);
            prev_slash = false;
        }
    }
    // A run of backslashes is one slash; forward slashes next to one stay.
    let b = w.as_bytes();
    if w.starts_with("/cygdrive/") && ascii_letter_at(b, 10) && (b.len() == 11 || b[11] == b'/') && !has_line_end(w.get(11..).unwrap_or("")) {
        let drive = (b[10] as char).to_ascii_lowercase();
        w = format!("/{drive}{}", &w[11..]);
    }
    let b = w.as_bytes();
    if ascii_letter_at(b, 0) && b.get(1) == Some(&b':') && (b.len() == 2 || b[2] == b'/') && !has_line_end(&w[2..]) {
        let drive = (b[0] as char).to_ascii_lowercase();
        w = format!("/{drive}{}", &w[2..]);
    } else if ascii_letter_at(b, 0) && b.get(1) == Some(&b':') {
        return None;
    } else if w.starts_with("//") {
        return Some(w);
    } else if dialect != Posix && w.starts_with('/') {
        w = format!("/{cwd_drive}{w}");
    }
    if w.contains(':') {
        return None;
    }
    for part in w.split('/') {
        if part != "." && part != ".." && !part.is_empty() && part.chars().all(|c| c == '.' || c == ' ') {
            return None;
        }
    }
    Some(w)
}

/// /c/Users/me -> C:\Users\me. None for what has no Windows path.
pub fn native_windows_path(canon: &str) -> Option<String> {
    let (drive, rest) = single_letter_root(canon)?;
    let tail = if rest.is_empty() { "/" } else { rest };
    Some(format!("{}:{}", drive.to_ascii_uppercase(), tail.replace('/', "\\")))
}

/// ^/([a-zA-Z])(/.*)?$
fn single_letter_root(canon: &str) -> Option<(char, &str)> {
    let b = canon.as_bytes();
    if b.first() == Some(&b'/') && ascii_letter_at(b, 1) && (b.len() == 2 || b[2] == b'/') && !has_line_end(&canon[2..]) {
        Some((b[1] as char, &canon[2..]))
    } else {
        None
    }
}

fn drive_form(canon: &str) -> String {
    match single_letter_root(canon) {
        Some((d, rest)) => format!("{}:{}", d.to_ascii_uppercase(), if rest.is_empty() { "/" } else { rest }),
        None => canon.to_string(),
    }
}

enum Nested {
    Text(Dialect, String),
    File(Dialect, String),
    Opaque,
}

/// atob as Node does it: characters outside the alphabet, '=' included, are passed over.
fn node_base64(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0;
    for b in s.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

fn powershell_payload(args: &[String], stdin: Option<&str>) -> R<Option<Nested>> {
    let from_stdin = |none: Option<Nested>| match stdin {
        Some(s) if !s.is_empty() => Some(Nested::Text(Ps, s.to_string())),
        _ => none,
    };
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if rx!(r"(?i-u)^-c(o(m(m(a(n(d)?)?)?)?)?)?$").is_match(a.as_bytes()) {
            let rest = args[i + 1..].join(" ");
            if rest == "-" || rest.is_empty() {
                return Ok(from_stdin(Some(Nested::Opaque)));
            }
            return Ok(Some(Nested::Text(Ps, rest)));
        }
        if rx!(r"(?i-u)^-(e|ec|en|enc[A-Za-z0-9_]*)$").is_match(a.as_bytes()) {
            let b64 = at(args, i + 1).unwrap_or("");
            if b64.is_empty() || !b64.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')) {
                return Ok(Some(Nested::Opaque));
            }
            let raw = node_base64(b64);
            let units: Vec<u16> = raw.chunks_exact(2).map(|p| u16::from_le_bytes([p[0], p[1]])).collect();
            let text = String::from_utf16(&units).map_err(|_| Unsure("half a surrogate pair in encoded PowerShell"))?;
            return Ok(Some(Nested::Text(Ps, text)));
        }
        if rx!(r"(?i-u)^-f(i(l(e)?)?)?$").is_match(a.as_bytes()) {
            return Ok(Some(match at(args, i + 1) {
                Some(f) if !f.is_empty() => Nested::File(Ps, f.to_string()),
                _ => Nested::Opaque,
            }));
        }
        if rx!(r"(?i-u)^-(ex|ep|exec[A-Za-z0-9_]*|w|win[A-Za-z0-9_]*|inputformat|if|outputformat|of|version|v|psconsolefile|configurationname|config|wd|workingdirectory|custompipename|settingsfile)$").is_match(a.as_bytes()) {
            i += 2;
            continue;
        }
        if a == "-" {
            return Ok(from_stdin(Some(Nested::Opaque)));
        }
        if a.starts_with('-') {
            i += 1;
            continue;
        }
        return Ok(Some(Nested::Text(Ps, args[i..].join(" "))));
    }
    Ok(from_stdin(None))
}

fn cmd_payload(args: &[String]) -> Option<Nested> {
    for (i, a) in args.iter().enumerate() {
        let slashes = a.bytes().take_while(|b| *b == b'/').count();
        if slashes > 0 {
            if let Some(letter) = a[slashes..].chars().next() {
                let rest = &a[slashes + letter.len_utf8()..];
                if matches!(letter, 'c' | 'k' | 'C' | 'K') && !has_line_end(rest) {
                    let mut words: Vec<&str> = Vec::new();
                    if !rest.is_empty() {
                        words.push(rest);
                    }
                    words.extend(args[i + 1..].iter().map(String::as_str).filter(|w| !w.is_empty()));
                    return Some(Nested::Text(Cmd, words.join(" ")));
                }
            }
        }
        if !a.starts_with('/') {
            break;
        }
    }
    None
}

// ------------------------------------------------------------------ rules.ts

fn shell_tokens(cmd: &str) -> Vec<Result<String, String>> {
    // Ok = a word, Err = an operator.
    let s = chars_of(cmd);
    let n = s.len();
    let mut out: Vec<Result<String, String>> = Vec::new();
    let mut cur = String::new();
    let mut has = false;
    macro_rules! push {
        () => {
            if has {
                out.push(Ok(std::mem::take(&mut cur)));
            } else {
                cur.clear();
            }
            has = false;
        };
    }
    let mut i = 0;
    while i < n {
        let c = s[i];
        if c == '\'' || c == '"' {
            let stop = index_of_char(&s, c, i + 1).unwrap_or(n);
            cur.push_str(&slice(&s, i + 1, stop));
            has = true;
            i = stop + 1;
            continue;
        }
        if c == '\\' && i + 1 < n && " '\"\\$|&;()<>\t".contains(s[i + 1]) {
            cur.push(s[i + 1]);
            has = true;
            i += 2;
            continue;
        }
        if c == '\\' && s.get(i + 1) == Some(&'\n') {
            push!();
            i += 2;
            continue;
        }
        if c == ' ' || c == '\t' {
            push!();
            i += 1;
            continue;
        }
        let two = slice(&s, i, i + 2);
        if two == "&&" || two == "||" || two == ">>" || two == "<<" {
            push!();
            out.push(Err(two));
            i += 2;
            continue;
        }
        if c == '|' || c == ';' || c == '\n' || c == '&' {
            push!();
            out.push(Err(if c == '\n' { ";".to_string() } else { c.to_string() }));
            i += 1;
            continue;
        }
        if c == '>' || c == '<' {
            if !cur.is_empty() && cur.bytes().all(|b| b.is_ascii_digit()) {
                cur.clear();
                has = false;
            } else {
                push!();
            }
            if s.get(i + 1) == Some(&'&') {
                i += 1;
            }
            out.push(Err(c.to_string()));
            i += 1;
            continue;
        }
        cur.push(c);
        has = true;
        i += 1;
    }
    push!();
    out
}

fn segments(text: &str) -> Vec<Seg> {
    let mut out: Vec<Seg> = Vec::new();
    let mut cur: Vec<String> = Vec::new();
    let mut redirect = false;
    let mut piped: Option<Vec<String>> = None;
    fn flush(out: &mut Vec<Seg>, cur: &mut Vec<String>, piped: &mut Option<Vec<String>>, pipe: bool) {
        let mut made = None;
        if !cur.is_empty() {
            let seg = Seg { argv: std::mem::take(cur), from: piped.take(), ..Seg::default() };
            made = Some(seg.argv.clone());
            out.push(seg);
        }
        cur.clear();
        *piped = if pipe { made } else { None };
    }
    for t in shell_tokens(text) {
        match t {
            Err(op) => {
                if op == ">" || op == ">>" || op == "<" || op == "<<" {
                    redirect = true;
                } else {
                    flush(&mut out, &mut cur, &mut piped, op == "|");
                }
            }
            Ok(word) => {
                if redirect {
                    redirect = false;
                } else {
                    cur.push(word);
                }
            }
        }
    }
    flush(&mut out, &mut cur, &mut piped, false);
    out
}

struct Heredoc {
    head: String,
    body: Option<String>,
    body_expands: bool,
}

/// One command that writes several files, a heredoc each (rules.ts `writtenFiles`): the files' text apart from the commands.
fn written_files(command: &str) -> Option<Heredoc> {
    const WORD: &str = r"[A-Za-z0-9_./][A-Za-z0-9_./-]*";
    let step = format!(r"(?:mkdir -p|cd)(?: {WORD})+");
    let file = format!(r"{WORD}\.(?:[cm]?[jt]sx?|json|md|txt|csv|css|html|svg|xml|ya?ml|toml|py|rs|go|java|swift|sql)");
    let step_line = rx!(format!(r"(?-u)^(?:{step}(?: && {step})*)?$"));
    let write_line = rx!(format!(r"(?-u)^(?:{step} && )*cat (?:>>? ?{file} <<'([A-Za-z0-9_]+)'|<<'([A-Za-z0-9_]+)' >>? ?{file})$"));
    let runs_text = rx!(format!(r"(?-u)(?:^|\n|\r|{WS}|[;&|(`])(?:\.|source|eval){WS}"));
    let lines: Vec<&str> = command.split('\n').collect();
    let (mut head, mut bodies): (Vec<&str>, Vec<String>) = (Vec::new(), Vec::new());
    let mut i = 0;
    while i < lines.len() {
        let caps = write_line.captures(lines[i].as_bytes());
        if let Some(c) = caps {
            let tag = c.get(1).or_else(|| c.get(2)).map(|m| m.as_bytes()).unwrap_or(b"");
            let Some(n) = lines[i + 1..].iter().position(|l| l.as_bytes() == tag) else { break };
            if lines[i + 1].starts_with("#!") {
                break;
            }
            bodies.push(lines[i + 1..i + 1 + n].join("\n"));
            head.push(lines[i]);
            i += n + 2;
        } else if step_line.is_match(lines[i].as_bytes()) {
            head.push(lines[i]);
            i += 1;
        } else {
            break;
        }
    }
    let rest = lines[i.min(lines.len())..].join("\n");
    if bodies.is_empty() || runs_text.is_match(rest.as_bytes()) {
        return None;
    }
    let mut all = head.join("\n");
    all.push('\n');
    all.push_str(&rest);
    Some(Heredoc { head: all, body: Some(bodies.join("\n")), body_expands: false })
}

fn split_heredoc(command: &str) -> Heredoc {
    if let Some(files) = written_files(command) {
        return files;
    }
    let re = rx!(format!(r#"(?-u)<<-?{WS}*(['"]?)([A-Za-z0-9_]+)['"]?"#));
    let plain = |c: &str| Heredoc { head: c.to_string(), body: None, body_expands: false };
    let bytes = command.as_bytes();
    let Some(caps) = re.captures(bytes) else { return plain(command) };
    let Some(nl) = command.find('\n') else { return plain(command) };
    if caps.get(0).unwrap().start() > nl {
        return plain(command);
    }
    let tag = std::str::from_utf8(caps.get(2).unwrap().as_bytes()).unwrap_or("");
    let quoted = !caps.get(1).unwrap().as_bytes().is_empty();
    let rest: Vec<&str> = command[nl + 1..].split('\n').collect();
    let end = rest.iter().position(|l| *l == tag);
    let mut head_lines: Vec<&str> = vec![&command[..nl]];
    if let Some(e) = end {
        head_lines.extend_from_slice(&rest[e + 1..]);
    }
    let body_lines = match end {
        Some(e) => &rest[..e],
        None => &rest[..],
    };
    Heredoc { head: head_lines.join("\n"), body: Some(body_lines.join("\n")), body_expands: !quoted }
}

fn is_compound(w: &str) -> bool {
    matches!(w, "if" | "then" | "elif" | "else" | "fi" | "while" | "until" | "do" | "done" | "esac" | "in" | "!" | "{" | "}" | "coproc")
}

fn is_wrapper(w: &str) -> bool {
    matches!(w, "sudo" | "env" | "nohup" | "time" | "command" | "exec" | "caffeinate" | "nice" | "builtin")
}

/// ^\w+=
fn starts_with_assign(w: &str) -> bool {
    let n = w.bytes().take_while(|b| is_word_byte(*b)).count();
    n > 0 && w.as_bytes().get(n) == Some(&b'=')
}

fn bare(argv: &[String]) -> Vec<String> {
    let mut i = 0;
    while i < argv.len() {
        let w = argv[i].as_str();
        if matches!(w, "for" | "select" | "case") {
            return Vec::new();
        }
        if w == "function" {
            i += 2;
        } else if is_compound(w) || starts_with_assign(w) {
            i += 1;
        } else if is_wrapper(&basename(w)) {
            i += 1;
            while i < argv.len() && argv[i].starts_with('-') {
                i += 1;
            }
        } else if basename(w) == "timeout" {
            i += 2;
        } else {
            break;
        }
    }
    argv.get(i..).map(<[String]>::to_vec).unwrap_or_default()
}

fn base(w: &str) -> String {
    let last = w.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".com"] {
        if let Some(stem) = last.strip_suffix(ext) {
            return stem.to_string();
        }
    }
    last
}

fn is_interpreter(p: &str) -> bool {
    if let Some(rest) = p.strip_prefix("python") {
        if rest.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            return true;
        }
    }
    matches!(p, "osascript" | "py" | "node" | "ruby" | "perl" | "swift" | "sh" | "bash" | "zsh" | "dash" | "php" | "lua" | "wscript" | "cscript")
}

fn is_shell(p: &str) -> bool {
    matches!(p, "sh" | "bash" | "zsh" | "dash")
}

fn is_ps_shell(p: &str) -> bool {
    matches!(p, "powershell" | "pwsh")
}

fn is_input_program(p: &str) -> bool {
    matches!(p, "cliclick" | "xdotool" | "ydotool" | "autohotkey" | "autohotkey32" | "autohotkey64" | "autohotkeyu64" | "ahk" | "autoit3")
}

fn is_nircmd_input(a: &str) -> bool {
    let l = a.to_ascii_lowercase();
    a.is_ascii() && matches!(l.as_str(), "sendkey" | "sendkeypress" | "sendmouse" | "setcursor" | "setcursorwin")
}

fn word_edge(b: &[u8], i: usize) -> bool {
    let before = i > 0 && is_word_byte(b[i - 1]);
    let after = i < b.len() && is_word_byte(b[i]);
    before != after
}

/// Where `needle` (lowercase ASCII) stands as a whole word, ignoring ASCII case.
fn whole_words_ci<'t>(b: &'t [u8], needle: &'t [u8]) -> impl Iterator<Item = usize> + 't {
    (0..=b.len().saturating_sub(needle.len())).filter(move |&i| b.len() >= needle.len() && b[i..i + needle.len()].eq_ignore_ascii_case(needle) && word_edge(b, i) && word_edge(b, i + needle.len()))
}

/// How many bytes of `b`, from `start`, are `units` UTF-16 code units of text.
fn utf16_window(b: &[u8], start: usize, units: usize) -> usize {
    let mut used = 0;
    let mut i = start;
    while i < b.len() {
        let lead = b[i];
        let (width, cost) = if lead < 0x80 { (1, 1) } else if lead >= 0xF0 { (4, 2) } else if lead >= 0xE0 { (3, 1) } else { (2, 1) };
        if used + cost > units {
            break;
        }
        used += cost;
        i += width;
    }
    i
}

fn word_then_within(b: &[u8], first: &[u8], then: &[&[u8]]) -> bool {
    whole_words_ci(b, first).any(|at| {
        let from = at + first.len();
        let limit = utf16_window(b, from, 4000);
        then.iter().any(|t| {
            whole_words_ci(b, t).any(|hit| hit >= from && hit <= limit) ||
            // A word starting with a dot: the dot itself is no word character.
            false
        })
    })
}

/// \bForms\.SendKeys\b | \bWScript\.Shell\b[\s\S]{0,4000}?\.SendKeys\b | \buser32\b[\s\S]{0,4000}?\b(...)\b, ignoring case
fn windows_input_code(code: &str) -> bool {
    let b = code.as_bytes();
    if whole_words_ci(b, b"forms.sendkeys").next().is_some() {
        return true;
    }
    let dotted_after = |from: usize, limit: usize| {
        (from..=limit.min(b.len().saturating_sub(9))).any(|i| b.len() >= 9 && b[i..i + 9].eq_ignore_ascii_case(b".sendkeys") && word_edge(b, i + 9))
    };
    if whole_words_ci(b, b"wscript.shell").any(|at| {
        let from = at + 13;
        dotted_after(from, utf16_window(b, from, 4000))
    }) {
        return true;
    }
    word_then_within(b, b"user32", &[b"sendinput", b"keybd_event", b"mouse_event", b"setcursorpos"])
}

fn drives_input(code: &str) -> bool {
    rx!(r"(?si-u)system events.*\b(keystroke|key code|key down|key up|click|perform action|set (the )?value of)\b").is_match(code.as_bytes())
        || rx!(r"(?-u)\bCGEvent(Create[A-Za-z0-9_]*|Post[A-Za-z0-9_]*|SetType)\b|\bpyautogui\b|\bpynput\b|\brobotjs\b|@nut-tree|\bAXUIElementPerformAction\b|\bkAXPressAction\b").is_match(code.as_bytes())
        || windows_input_code(code)
}

fn finder_delete(code: &str) -> bool {
    rx!(format!(r"(?si-u)finder.*\b(delete\b|empty({WS}+the)?{WS}+trash|move\b.*\bto{WS}+(the{WS}+)?trash)")).is_match(code.as_bytes())
}

fn code_delete(code: &str) -> bool {
    rx!(r"(?-u)\b(shutil\.rmtree|os\.(remove|unlink|rmdir)|fs\.(rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync)|rimraf|FileUtils\.rm[A-Za-z0-9_]*|trashItem|removeItem)\b").is_match(code.as_bytes())
}

fn script_arg(args: &[String]) -> Option<String> {
    for a in args {
        if a == "-e" || a == "-c" || a == "-m" {
            return None;
        }
        if !a.starts_with('-') {
            return Some(a.clone());
        }
    }
    None
}

fn fold(s: &str, ctx: &Ctx) -> String {
    if ctx.windows {
        s.to_lowercase()
    } else {
        s.to_string()
    }
}

/// `$NAME`, `${NAME}` (and `$env:NAME`) replaced by a value, as the TypeScript's /\$\{?(env:)?(A|B)\}?/g does.
fn replace_dollar(word: &str, names: &[&str], env_prefix: bool, ci: bool, value: &str) -> String {
    let b = word.as_bytes();
    let eq = |x: &[u8], y: &[u8]| if ci { x.eq_ignore_ascii_case(y) } else { x == y };
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    'outer: while i < b.len() {
        if b[i] == b'$' {
            // The optional parts are greedy, and the regex backs out of them when the name does not follow.
            for skip_brace in [true, false] {
                let mut j = i + 1;
                if skip_brace {
                    if b.get(j) != Some(&b'{') {
                        continue;
                    }
                    j += 1;
                }
                for skip_env in [true, false] {
                    let mut k = j;
                    if skip_env {
                        if !env_prefix || b.len() < k + 4 || !eq(&b[k..k + 4], b"env:") {
                            continue;
                        }
                        k += 4;
                    }
                    for name in names {
                        let n = name.as_bytes();
                        if b.len() >= k + n.len() && eq(&b[k..k + n.len()], n) {
                            let mut end = k + n.len();
                            if b.get(end) == Some(&b'}') {
                                end += 1;
                            }
                            out.extend_from_slice(value.as_bytes());
                            i = end;
                            continue 'outer;
                        }
                    }
                }
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `%NAME%` replaced by a value, ignoring case.
fn replace_percent(word: &str, names: &[&str], value: &str) -> String {
    let b = word.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    'outer: while i < b.len() {
        if b[i] == b'%' {
            for name in names {
                let n = name.as_bytes();
                let end = i + 1 + n.len();
                if b.len() > end && b[i + 1..end].eq_ignore_ascii_case(n) && b[end] == b'%' {
                    out.extend_from_slice(value.as_bytes());
                    i = end + 1;
                    continue 'outer;
                }
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A replacement text in JavaScript treats `$&` and friends specially. Such a folder is Electron's to judge.
fn check_plain(value: &str) -> R<()> {
    if value.contains('$') {
        Err(Unsure("a $ in a folder name"))
    } else {
        Ok(())
    }
}

fn expand(word: &str, ctx: &Ctx, cwd: &str, dialect: Dialect) -> R<Option<String>> {
    if ctx.windows || dialect != Posix {
        return expand_windows_aware(word, ctx, cwd, dialect);
    }
    let mut w = word.to_string();
    if w == "~" || w.starts_with("~/") {
        w = format!("{}{}", ctx.home, &w[1..]);
    }
    check_plain(&ctx.home)?;
    check_plain(cwd)?;
    w = replace_dollar(&w, &["HOME"], false, false, &ctx.home);
    w = replace_dollar(&w, &["PWD"], false, false, cwd);
    if let Some(t) = ctx.temp_dirs.first().filter(|t| !t.is_empty()) {
        check_plain(t)?;
        w = replace_dollar(&w, &["TMPDIR"], false, false, t);
    }
    Ok(if w.contains(['$', '`']) || w.starts_with('~') { None } else { Some(w) })
}

fn expand_windows_aware(word: &str, ctx: &Ctx, cwd: &str, dialect: Dialect) -> R<Option<String>> {
    let form = |p: &str| if ctx.windows { drive_form(p) } else { p.to_string() };
    let home = form(&ctx.home);
    let here = form(cwd);
    let temp = ctx.temp_dirs.first().filter(|t| !t.is_empty()).map(|t| form(t));
    check_plain(&home)?;
    check_plain(&here)?;
    if let Some(t) = &temp {
        check_plain(t)?;
    }
    let mut w = word.to_string();
    if w == "~" || w.starts_with("~/") || w.starts_with("~\\") {
        w = format!("{home}{}", &w[1..]);
    }
    if dialect == Cmd {
        w = replace_percent(&w, &["USERPROFILE", "HOME"], &home);
        w = replace_percent(&w, &["CD"], &here);
        if let Some(t) = &temp {
            w = replace_percent(&w, &["TEMP", "TMP"], t);
        }
    } else {
        w = replace_dollar(&w, &["HOME", "USERPROFILE"], true, true, &home);
        w = replace_dollar(&w, &["PWD"], false, true, &here);
        if let Some(t) = &temp {
            w = replace_dollar(&w, &["TMPDIR", "TEMP", "TMP"], true, true, t);
        }
    }
    if w.contains(['$', '`']) || w.starts_with('~') || has_cmd_variable(&w) || (dialect == Cmd && w.contains('%')) {
        return Ok(None);
    }
    if !ctx.windows {
        return Ok(Some(w));
    }
    let drive = single_letter_root(cwd).map_or("c".to_string(), |(d, _)| d.to_ascii_lowercase().to_string());
    Ok(canon_windows_path(&w, dialect, &drive))
}

/// /%[^%\s]+%/
fn has_cmd_variable(w: &str) -> bool {
    let c = chars_of(w);
    for (i, ch) in c.iter().enumerate() {
        if *ch != '%' {
            continue;
        }
        let n = c[i + 1..].iter().take_while(|x| **x != '%' && !is_js_space(**x)).count();
        if n > 0 && c.get(i + 1 + n) == Some(&'%') {
            return true;
        }
    }
    false
}

fn real_place(path: &str, ctx: &Ctx) -> R<String> {
    if ctx.disk.realpath("/").is_none() {
        return Ok(path.to_string());
    }
    let mut tail: Vec<String> = vec![basename(path)];
    let mut dir = dirname(path);
    loop {
        match ctx.disk.realpath(&dir) {
            Some(Ok(real)) => {
                let mut parts = vec![real];
                parts.extend(tail.iter().cloned());
                return Ok(join_paths(&parts));
            }
            _ => {
                if dir == "/" || dir == "." {
                    return Ok(path.to_string());
                }
                tail.insert(0, basename(&dir));
                dir = dirname(&dir);
            }
        }
    }
}

fn strictly_in(path: &str, folder: &str, ctx: &Ctx) -> bool {
    let p = fold(path, ctx);
    let dir = fold(folder, ctx);
    let prefix = if dir.ends_with('/') { dir.clone() } else { format!("{dir}/") };
    p != dir && p.starts_with(&prefix)
}

#[derive(PartialEq)]
enum Place {
    Inside,
    Temp,
    Outside,
    Unknown,
}

struct Located {
    place: Place,
    path: String,
}

fn strip_one_slash(s: &str) -> &str {
    s.strip_suffix('/').unwrap_or(s)
}

fn place_of(word: &str, ctx: &Ctx, cwd: &str, dialect: Dialect) -> R<Located> {
    let Some(raw) = expand(word, ctx, cwd, dialect)? else {
        return Ok(Located { place: Place::Unknown, path: word.to_string() });
    };
    let literal = match raw.find(['*', '?', '[', '{']) {
        None => raw.clone(),
        Some(glob) => {
            let keep = raw[..glob].rfind('/').map_or(0, |s| s + 1);
            format!("{}*", &raw[..keep])
        }
    };
    let path = real_place(&resolve(cwd, &literal)?, ctx)?;
    let has_real = ctx.disk.realpath("/").is_some();
    let real = |d: &str| -> R<String> {
        if has_real {
            let placed = real_place(&format!("{}/x", strip_one_slash(d)), ctx)?;
            Ok(placed[..placed.len().saturating_sub(2)].to_string())
        } else {
            Ok(strip_one_slash(d).to_string())
        }
    };
    if strictly_in(&path, &real(&ctx.workspace)?, ctx) {
        return Ok(Located { place: Place::Inside, path });
    }
    for d in &ctx.temp_dirs {
        if strictly_in(&path, &real(d)?, ctx) {
            return Ok(Located { place: Place::Temp, path });
        }
    }
    Ok(Located { place: Place::Outside, path })
}

#[derive(Default)]
struct Del {
    targets: Vec<String>,
    unknown: bool,
    dirs: Vec<String>,
}

fn operands(list: &[String]) -> Vec<String> {
    match list.iter().position(|a| a == "--") {
        Some(dd) => list[..dd].iter().filter(|a| !a.starts_with('-')).chain(list[dd + 1..].iter()).cloned().collect(),
        None => list.iter().filter(|a| !a.starts_with('-')).cloned().collect(),
    }
}

fn is_rm_like(p: &str) -> bool {
    matches!(p, "rm" | "rmdir" | "unlink" | "trash")
}

fn find_roots(args: &[String], stop_at_bang: bool) -> Vec<String> {
    let mut roots = Vec::new();
    for a in args {
        if a.starts_with('-') || a == "(" || (stop_at_bang && a == "!") {
            break;
        }
        roots.push(a.clone());
    }
    if roots.is_empty() {
        roots.push(".".to_string());
    }
    roots
}

fn find_exec_deletes(args: &[String]) -> bool {
    match args.iter().position(|a| matches!(a.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir")) {
        Some(i) => is_rm_like(&base(at(args, i + 1).unwrap_or(""))),
        None => false,
    }
}

/// /^-[a-zA-Z]*X/
fn short_flag_has(a: &str, x: u8) -> bool {
    a.strip_prefix('-').is_some_and(|r| r.bytes().take_while(u8::is_ascii_alphabetic).any(|b| b == x))
}

fn deletes(argv: &[String], seg: &Seg) -> Option<Del> {
    let p = base(at(argv, 0).unwrap_or(""));
    let args = &argv[argv.len().min(1)..];
    if matches!(p.as_str(), "rm" | "rmdir" | "unlink" | "shred" | "srm" | "trash" | "trash-put") {
        return Some(Del { targets: operands(args), ..Del::default() });
    }
    if p == "gio" && at(args, 0) == Some("trash") {
        return Some(Del { targets: operands(&args[1..]), ..Del::default() });
    }
    if matches!(p.as_str(), "mv" | "move" | "move-item" | "mi") {
        let ops = operands(args);
        let dest = ops.last().map(String::as_str).unwrap_or("");
        if ops.len() >= 2 && (rx!(r"(?-u)(^|/)\.Trash(/|$)").is_match(dest.as_bytes()) || rx!(r"(?i-u)(^|[\\/])\$Recycle\.Bin([\\/]|$)").is_match(dest.as_bytes())) {
            return Some(Del { targets: ops[..ops.len() - 1].to_vec(), ..Del::default() });
        }
        return None;
    }
    if p == "robocopy" && args.iter().any(|a| a.eq_ignore_ascii_case("/mir") || a.eq_ignore_ascii_case("/purge")) {
        let ops: Vec<&String> = args.iter().filter(|a| !a.starts_with('/')).collect();
        return Some(match ops.get(1) {
            Some(d) if !d.is_empty() => Del { dirs: vec![(*d).clone()], ..Del::default() },
            _ => Del { unknown: true, ..Del::default() },
        });
    }
    if p == "find" && (args.iter().any(|a| a == "-delete") || find_exec_deletes(args)) {
        return Some(Del { dirs: find_roots(args, true), ..Del::default() });
    }
    if p == "git" {
        let mut i = 0;
        let mut dir = ".".to_string();
        while i < args.len() && args[i].starts_with('-') {
            if args[i] == "-C" {
                dir = at(args, i + 1).filter(|d| !d.is_empty() || args.len() > i + 1).unwrap_or(".").to_string();
                i += 2;
            } else {
                i += 1;
            }
        }
        if at(args, i) == Some("clean") {
            let rest = &args[i + 1..];
            if rest.iter().any(|a| short_flag_has(a, b'f') || a == "--force") && !rest.iter().any(|a| short_flag_has(a, b'n') || a == "--dry-run") {
                return Some(Del { dirs: vec![dir], ..Del::default() });
            }
        }
        return None;
    }
    if p == "xargs" {
        let kept: Vec<String> = args.iter().enumerate().filter(|(i, a)| !(a.starts_with('-') && *i < 3)).map(|(_, a)| a.clone()).collect();
        let inner = bare(&kept);
        if !is_rm_like(&base(at(&inner, 0).unwrap_or(""))) {
            return None;
        }
        let feeder = seg.from.as_ref().map(|f| bare(f)).unwrap_or_default();
        if base(at(&feeder, 0).unwrap_or("")) == "find" {
            return Some(Del { dirs: find_roots(&feeder[1..], false), ..Del::default() });
        }
        return Some(Del { unknown: true, ..Del::default() });
    }
    None
}

fn short_path(p: &str, ctx: &Ctx) -> String {
    let home = fold(&ctx.home, ctx);
    let path = fold(p, ctx);
    if path == home {
        return "~".to_string();
    }
    if path.starts_with(&format!("{home}/")) {
        // Lower-casing can change a string's length; the TypeScript slices by the home's.
        let cut = p.char_indices().nth(ctx.home.chars().count() + 1).map_or(p.len(), |(i, _)| i);
        return format!("~/{}", &p[cut..]);
    }
    if ctx.windows {
        if let Some((d, rest)) = single_letter_root(p) {
            return format!("{}:{}", d.to_ascii_uppercase(), if rest.is_empty() { "\\".to_string() } else { rest.replace('/', "\\") });
        }
    }
    p.to_string()
}

fn detail_of(command: &str) -> R<String> {
    if utf16_len(command) > 300 {
        Ok(format!("{}…", utf16_prefix(command, 299)?))
    } else {
        Ok(command.to_string())
    }
}

fn ask_delete(paths: &[String], command: &str, ctx: &Ctx) -> R<Verdict> {
    let more = if paths.len() > 1 { format!(" and {} more", paths.len() - 1) } else { String::new() };
    let title = match paths.first() {
        Some(first) if !first.is_empty() => format!("Delete {}{more}?", short_path(first, ctx)),
        _ => "Delete files outside this task?".to_string(),
    };
    Ok(Ask { title, detail: detail_of(command)? })
}

fn ask_dynamic(command: &str) -> R<Verdict> {
    Ok(Ask { title: "Run a command whose name is only known when it runs?".to_string(), detail: detail_of(command)? })
}

fn dynamic_name(word: &str) -> bool {
    const VARS: [&str; 6] = ["HOME", "PWD", "TMPDIR", "USERPROFILE", "TEMP", "TMP"];
    let b = word.as_bytes();
    let mut left: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    'outer: while i < b.len() {
        if b[i] == b'$' {
            if b.get(i + 1) == Some(&b'{') {
                for v in VARS {
                    let end = i + 2 + v.len();
                    if b.len() > end && &b[i + 2..end] == v.as_bytes() && b[end] == b'}' {
                        i = end + 1;
                        continue 'outer;
                    }
                }
            }
            for v in VARS {
                let end = i + 1 + v.len();
                if b.len() >= end && &b[i + 1..end] == v.as_bytes() && !b.get(end).is_some_and(|x| is_word_byte(*x)) {
                    i = end;
                    continue 'outer;
                }
            }
        }
        left.push(b[i]);
        i += 1;
    }
    left.is_empty() || left.iter().any(|x| *x == b'$' || *x == b'`')
}

fn ps_dynamic(word: &str) -> bool {
    const KNOWN: [&str; 14] = ["HOME", "PWD", "PSScriptRoot", "env:USERPROFILE", "env:HOME", "env:TEMP", "env:TMP", "env:SystemRoot", "env:windir", "env:ProgramFiles", "env:ProgramFiles(x86)", "env:ProgramData", "env:LOCALAPPDATA", "env:APPDATA"];
    let b = word.as_bytes();
    let mut left: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    'outer: while i < b.len() {
        if b[i] == b'$' {
            if b.get(i + 1) == Some(&b'{') {
                for v in KNOWN {
                    let end = i + 2 + v.len();
                    if b.len() > end && b[i + 2..end].eq_ignore_ascii_case(v.as_bytes()) && b[end] == b'}' {
                        i = end + 1;
                        continue 'outer;
                    }
                }
            }
            for v in KNOWN {
                let end = i + 1 + v.len();
                if b.len() >= end && b[i + 1..end].eq_ignore_ascii_case(v.as_bytes()) && !b.get(end).is_some_and(|x| is_word_byte(*x) || matches!(*x, b':' | b'.' | b'[' | b'(')) {
                    i = end;
                    continue 'outer;
                }
            }
        }
        left.push(b[i]);
        i += 1;
    }
    left.is_empty() || left.contains(&b'$')
}

fn judge_nested(n: Option<Nested>, command: &str, ctx: &Ctx, cwd: &str, depth: u32) -> R<Verdict> {
    let Some(n) = n else { return Ok(Allow) };
    if matches!(n, Nested::Opaque) || depth >= 3 {
        return ask_delete(&[], command, ctx);
    }
    let mut inner = ctx.clone();
    inner.cwd = cwd.to_string();
    match n {
        Nested::Text(d, text) => judge_shell(&text, &inner, depth + 1, d),
        Nested::File(d, file) => {
            let expanded = expand(&file, ctx, cwd, d)?.unwrap_or_else(|| file.clone());
            match ctx.disk.read_file(&resolve(cwd, &expanded)?) {
                Some(body) if !body.is_empty() => judge_shell(&body, &inner, depth + 1, d),
                _ => ask_delete(&[], command, ctx),
            }
        }
        Nested::Opaque => unreachable!(),
    }
}

fn judge_delete(del: Del, command: &str, ctx: &Ctx, cwd: &str, cwd_known: bool, dialect: Dialect) -> R<Verdict> {
    if del.unknown || !cwd_known {
        return ask_delete(&[], command, ctx);
    }
    let mut places: Vec<Located> = Vec::new();
    // Targets first in the answer, whatever order the work is done in; TypeScript asks about folders first.
    let mut in_folders: Vec<Located> = Vec::new();
    for d in &del.dirs {
        let trimmed = d.strip_suffix(['\\', '/']).unwrap_or(d);
        let mut x = place_of(&format!("{trimmed}/x"), ctx, cwd, dialect)?;
        if let Some(p) = x.path.strip_suffix("/x") {
            x.path = p.to_string();
        }
        in_folders.push(x);
    }
    for t in &del.targets {
        places.push(place_of(t, ctx, cwd, dialect)?);
    }
    places.extend(in_folders);
    let risky: Vec<String> = places.into_iter().filter(|x| x.place == Place::Outside || x.place == Place::Unknown).map(|x| x.path).collect();
    if risky.is_empty() {
        Ok(Allow)
    } else {
        ask_delete(&risky, command, ctx)
    }
}

/// Inline code: any quoted path counts. A script file: only the literal given to the delete call itself
/// (rules.ts `judgeCodeDelete`: elsewhere in a file a quoted "/..." is regex text or a browser's path).
fn judge_code_delete(code: &str, command: &str, ctx: &Ctx, cwd: &str, dialect: Dialect, from_file: bool) -> R<Verdict> {
    let mut words: Vec<String> = Vec::new();
    if from_file {
        let call = rx!(r#"(?-u)\b(?:shutil\.rmtree|os\.(?:remove|unlink|rmdir)|fs\.(?:rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync)|rimraf(?:\.sync)?|FileUtils\.rm[A-Za-z0-9_]*|trashItem|removeItem)[ \t\r\n]*\(?[ \t\r\n]*(?:[A-Za-z0-9_]+:[ \t\r\n]*)?(?:'([^'\n]*)'|"([^"\n]*)")"#);
        let path_like = if ctx.windows { rx!(r"(?-u)^(?:[A-Za-z]:[\\/]|/|~[\\/])") } else { rx!(r"(?-u)^(?:/|~/)") };
        for caps in call.captures_iter(code.as_bytes()) {
            let m = caps.get(1).or_else(|| caps.get(2)).map(|m| m.as_bytes()).unwrap_or_default();
            if path_like.is_match(m) {
                words.push(String::from_utf8_lossy(m).into_owned());
            }
        }
    } else {
        let re = if ctx.windows { rx!(r#"(?-u)['"]((?:[A-Za-z]:[\\/]|/|~[\\/])[^'"\n]+)['"]"#) } else { rx!(r#"(?-u)['"]((?:/|~/)[^'"\n]+)['"]"#) };
        for caps in re.captures_iter(code.as_bytes()) {
            words.push(String::from_utf8_lossy(caps.get(1).unwrap().as_bytes()).into_owned());
        }
    }
    let mut out: Vec<String> = Vec::new();
    for word in words {
        let x = place_of(&word, ctx, cwd, dialect)?;
        if x.place == Place::Outside {
            out.push(x.path);
        }
    }
    if out.is_empty() {
        Ok(Allow)
    } else {
        ask_delete(&out, command, ctx)
    }
}

#[allow(clippy::too_many_arguments)]
fn judge_substitutions(words: &[String], subs: &[String], seen: &mut HashSet<usize>, command: &str, ctx: &Ctx, depth: u32, dialect: Dialect) -> R<Verdict> {
    let mut verdict = Allow;
    for word in words {
        for n in sub_refs(word) {
            let Some(text) = subs.get(n) else { continue };
            if !seen.insert(n) {
                continue;
            }
            let inner = if depth >= 3 { ask_delete(&[], command, ctx)? } else { judge_shell(text, ctx, depth + 1, dialect)? };
            if matches!(inner, Refuse(_)) {
                return Ok(inner);
            }
            if matches!(inner, Ask { .. }) && verdict == Allow {
                verdict = inner;
            }
        }
    }
    Ok(verdict)
}

fn script_dialect(word: &str) -> Option<Dialect> {
    let dot = word.rfind('.')?;
    let ext = &word[dot + 1..];
    if ext.is_empty() || !ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    match ext.to_ascii_lowercase().as_str() {
        "ps1" => Some(Ps),
        "bat" | "cmd" => Some(Cmd),
        _ => None,
    }
}

fn looks_like_path(word: &str, ctx: &Ctx) -> bool {
    word.contains('/') || (ctx.windows && word.contains('\\'))
}

fn refuse() -> Verdict {
    Refuse(REFUSE_INPUT.to_string())
}

/// The answer for one command.
pub fn judge_shell(command: &str, ctx: &Ctx, depth: u32, dialect: Dialect) -> R<Verdict> {
    if depth > 40 {
        return Err(Unsure("nested too deep"));
    }
    if dialect != Posix {
        return judge_windows_dialect(command, ctx, depth, dialect);
    }
    if command.contains(MARK) {
        return ask_delete(&[], command, ctx);
    }
    let split = split_heredoc(command);
    let body = split.body.clone();
    let lifted = posix_substitutions(&split.head)?;
    let head = posix_groups(&lifted.text)?;
    let mut subs = lifted.subs;
    if let (Some(b), true) = (&body, split.body_expands) {
        subs.extend(posix_substitutions(b)?.subs);
    }
    let mut seen: HashSet<usize> = HashSet::new();
    let mut cwd = ctx.cwd.clone();
    let mut cwd_known = !ctx.cwd_unknown;
    let mut pending = Allow;
    let here = |cwd: &str, known: bool| {
        let mut c = ctx.clone();
        c.cwd = cwd.to_string();
        c.cwd_unknown = !known;
        c
    };
    let mut subshells: Vec<(String, bool)> = Vec::new();
    for seg in segments(&head) {
        if seg.argv[0] == SUBSHELL_OPEN {
            subshells.push((cwd.clone(), cwd_known));
            continue;
        }
        if seg.argv[0] == SUBSHELL_CLOSE {
            if let Some((c, k)) = subshells.pop() {
                cwd = c;
                cwd_known = k;
            }
            continue;
        }
        let inner = judge_substitutions(&seg.argv, &subs, &mut seen, command, &here(&cwd, cwd_known), depth, Posix)?;
        if matches!(inner, Refuse(_)) {
            return Ok(inner);
        }
        if matches!(inner, Ask { .. }) && pending == Allow {
            pending = inner;
        }
        let argv = bare(&seg.argv);
        if argv.is_empty() {
            continue;
        }
        if dynamic_name(&argv[0]) {
            if pending == Allow {
                pending = ask_dynamic(command)?;
            }
            continue;
        }
        let p = base(&argv[0]);
        if p == "cd" {
            match expand(at(&argv, 1).unwrap_or(&ctx.home), ctx, &cwd, Posix)? {
                None => cwd_known = false,
                Some(to) => cwd = resolve(&cwd, &to)?,
            }
            continue;
        }
        if is_input_program(&p) || (p == "nircmd" && is_nircmd_input(at(&argv, 1).unwrap_or(""))) {
            return Ok(refuse());
        }
        if is_ps_shell(&p) || p == "cmd" {
            let joined = seg.from.as_ref().map(|f| f[1.min(f.len())..].join(" "));
            let stdin = body.as_deref().or(joined.as_deref());
            let payload = if p == "cmd" { cmd_payload(&argv[1..]) } else { powershell_payload(&argv[1..], stdin)? };
            let inner = judge_nested(payload, command, &here(&cwd, cwd_known), &cwd, depth)?;
            if matches!(inner, Refuse(_)) {
                return Ok(inner);
            }
            if matches!(inner, Ask { .. }) && pending == Allow {
                pending = inner;
            }
            continue;
        }
        if let Some(lang) = script_dialect(&argv[0]).filter(|_| looks_like_path(&argv[0], ctx)) {
            let inner = judge_nested(Some(Nested::File(lang, argv[0].clone())), command, &here(&cwd, cwd_known), &cwd, depth)?;
            if matches!(inner, Refuse(_)) {
                return Ok(inner);
            }
            if matches!(inner, Ask { .. }) && pending == Allow {
                pending = inner;
            }
            continue;
        }
        if is_interpreter(&p) || looks_like_path(&argv[0], ctx) {
            let args = &argv[1..];
            let script = if is_interpreter(&p) { script_arg(args) } else { Some(argv[0].clone()) };
            let has = |flag: &str| args.iter().any(|a| a == flag);
            let inline = script.as_deref().is_none_or(str::is_empty) || has("-e") || has("-c") || has("-m");
            let file = match (&script, inline) {
                (Some(s), false) => {
                    let e = expand(s, ctx, &cwd, Posix)?.unwrap_or_else(|| s.clone());
                    ctx.disk.read_file(&resolve(&cwd, &e)?)
                }
                _ => None,
            };
            let code = if inline {
                format!("{}\n{}", body.as_deref().unwrap_or(""), if args.is_empty() { head.clone() } else { args.join(" ") })
            } else {
                file.unwrap_or_default()
            };
            if drives_input(&code) {
                return Ok(refuse());
            }
            if is_shell(&p) && depth < 3 {
                let c = match args.iter().position(|a| a == "-c") {
                    Some(i) => at(args, i + 1).map(str::to_string),
                    None => body.clone(),
                };
                if let Some(c) = c.filter(|c| !c.is_empty()) {
                    let inner = judge_shell(&c, &here(&cwd, cwd_known), depth + 1, Posix)?;
                    if matches!(inner, Refuse(_)) {
                        return Ok(inner);
                    }
                    if matches!(inner, Ask { .. }) && pending == Allow {
                        pending = inner;
                    }
                }
            }
            if finder_delete(&code) && pending == Allow {
                pending = ask_delete(&[], command, ctx)?;
            }
            if code_delete(&code) && pending == Allow {
                pending = judge_code_delete(&code, command, ctx, &cwd, Posix, !inline)?;
            }
        }
        if p == "eval" && depth < 3 {
            let inner = judge_shell(&argv[1..].join(" "), &here(&cwd, cwd_known), depth + 1, Posix)?;
            if matches!(inner, Refuse(_)) {
                return Ok(inner);
            }
            if matches!(inner, Ask { .. }) && pending == Allow {
                pending = inner;
            }
        }
        if pending != Allow {
            continue;
        }
        if let Some(del) = deletes(&argv, &seg) {
            pending = judge_delete(del, command, ctx, &cwd, cwd_known, Posix)?;
        }
    }
    let all: Vec<String> = (0..subs.len()).map(sub_word).collect();
    let rest = judge_substitutions(&all, &subs, &mut seen, command, &here(&cwd, cwd_known), depth, Posix)?;
    if matches!(rest, Refuse(_)) {
        return Ok(rest);
    }
    Ok(if matches!(rest, Ask { .. }) && pending == Allow { rest } else { pending })
}

fn is_ps_delete(p: &str) -> bool {
    matches!(p, "remove-item" | "ri" | "rm" | "rmdir" | "rd" | "del" | "erase")
}

fn is_cmd_delete(p: &str) -> bool {
    matches!(p, "del" | "erase" | "rd" | "rmdir")
}

fn is_cd(p: &str) -> bool {
    matches!(p, "cd" | "chdir" | "set-location" | "sl" | "pushd")
}

fn is_ps_lister(p: &str) -> bool {
    matches!(p, "get-childitem" | "gci" | "dir" | "ls" | "get-item" | "gi")
}

fn is_read_only(p: &str) -> bool {
    matches!(p, "select-string" | "sls" | "findstr" | "grep" | "rg" | "echo" | "write-output" | "write-host" | "git")
}

struct PsPaths {
    paths: Vec<String>,
    what_if: bool,
}

fn ps_paths(args: &[String]) -> PsPaths {
    let mut paths = Vec::new();
    let mut what_if = false;
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if !a.starts_with('-') {
            paths.push(a.clone());
            i += 1;
            continue;
        }
        let colon = a.find(':').filter(|c| *c > 0);
        let name = colon.map_or(a.as_str(), |c| &a[..c]);
        let inline = colon.map(|c| &a[c + 1..]);
        if rx!(r"(?i-u)^-(p|pa|pat|path|l|li|lit[A-Za-z0-9_]*|pspath|lp)$").is_match(name.as_bytes()) {
            match inline {
                Some(v) => paths.push(v.to_string()),
                None => {
                    i += 1;
                    if let Some(v) = args.get(i) {
                        paths.push(v.clone());
                    }
                }
            }
        } else if rx!(r"(?i-u)^-(fi|filter|in|include|ex|exclude|cr|credential|st|stream|ea|erroraction|wa|warningaction|ia|informationaction|ev|errorvariable|wv|warningvariable|iv|informationvariable|ov|outvariable|ob|outbuffer|pv|pipelinevariable|de|depth)$").is_match(name.as_bytes()) {
            if inline.is_none() {
                i += 1;
            }
        } else if name.eq_ignore_ascii_case("-whatif") && !inline.unwrap_or("").eq_ignore_ascii_case("$false") {
            what_if = true;
        }
        i += 1;
    }
    PsPaths { paths, what_if }
}

fn ps_deletes(argv: &[String], seg: &Seg) -> Option<Del> {
    let p = base(&argv[0]);
    if p == "clear-recyclebin" {
        return Some(Del { unknown: true, ..Del::default() });
    }
    if !is_ps_delete(&p) {
        return None;
    }
    let got = ps_paths(&argv[1..]);
    if got.what_if {
        return None;
    }
    if !got.paths.is_empty() {
        return Some(Del { targets: got.paths, ..Del::default() });
    }
    if let Some(feeder) = &seg.from {
        if is_ps_lister(&base(at(feeder, 0).unwrap_or(""))) {
            let roots = ps_paths(&feeder[1.min(feeder.len())..]).paths;
            return Some(Del { dirs: if roots.is_empty() { vec![".".to_string()] } else { roots }, ..Del::default() });
        }
    }
    Some(Del { unknown: true, ..Del::default() })
}

/// /^\/[a-z](:.*)?$/i
fn is_cmd_switch(a: &str) -> bool {
    let b = a.as_bytes();
    b.first() == Some(&b'/') && ascii_letter_at(b, 1) && (b.len() == 2 || (b[2] == b':' && !has_line_end(&a[3..])))
}

fn cmd_deletes(argv: &[String]) -> Option<Del> {
    if !is_cmd_delete(&base(&argv[0])) {
        return None;
    }
    let targets: Vec<String> = argv[1..].iter().filter(|a| !is_cmd_switch(a)).cloned().collect();
    Some(if targets.is_empty() { Del { unknown: true, ..Del::default() } } else { Del { targets, ..Del::default() } })
}

/// /^\/[a-z]/i
fn starts_cmd_switch(a: &str) -> bool {
    let b = a.as_bytes();
    b.first() == Some(&b'/') && ascii_letter_at(b, 1)
}

fn cmd_bare(words: &[String]) -> Vec<String> {
    let mut argv = words.to_vec();
    if let Some(first) = argv.first_mut() {
        if first.starts_with('@') {
            first.remove(0);
        }
    }
    loop {
        let w = at(&argv, 0).unwrap_or("").to_lowercase();
        if w == "do" || w == "else" || w == "call" {
            argv.remove(0);
        } else if w == "start" {
            argv.remove(0);
            while at(&argv, 0) == Some("") || at(&argv, 0).is_some_and(starts_cmd_switch) {
                argv.remove(0);
            }
        } else if w == "if" {
            let found = argv.iter().enumerate().position(|(i, a)| {
                let l = a.to_lowercase();
                i > 0 && (is_cmd_delete(&l) || l == "cmd" || is_ps_shell(&l))
            });
            return match found {
                Some(i) if i > 0 => argv[i..].to_vec(),
                _ => Vec::new(),
            };
        } else {
            return argv;
        }
    }
}

fn ps_split_named(args: &[String]) -> Vec<String> {
    let re = rx!(r"(?i-u)^(-[a-z]+):(.+)$");
    let mut out = Vec::with_capacity(args.len());
    for a in args {
        match re.captures(a.as_bytes()) {
            Some(c) if !has_line_end(&String::from_utf8_lossy(c.get(2).unwrap().as_bytes())) => {
                out.push(String::from_utf8_lossy(c.get(1).unwrap().as_bytes()).into_owned());
                out.push(String::from_utf8_lossy(c.get(2).unwrap().as_bytes()).into_owned());
            }
            _ => out.push(a.clone()),
        }
    }
    out
}

fn start_process_line(given: &[String]) -> String {
    let args = ps_split_named(given);
    let own = rx!(r"(?i-u)^-(filepath|verb|wait|nonewwindow|passthru|credential|loaduserprofile|usenewenvironment|environment|workingdirectory|windowstyle|redirectstandard[A-Za-z0-9_]*)$");
    let mut words: Vec<String> = Vec::new();
    let mut rest: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if rx!(r"(?i-u)^-(f|file[A-Za-z0-9_]*)$").is_match(a.as_bytes()) {
            i += 1;
            words.push(at(&args, i).unwrap_or("").to_string());
        } else if rx!(r"(?i-u)^-(a|arg[A-Za-z0-9_]*)$").is_match(a.as_bytes()) {
            while i + 1 < args.len() && !own.is_match(args[i + 1].as_bytes()) {
                i += 1;
                rest.push(args[i].clone());
            }
        } else if rx!(r"(?i-u)^-(wo[A-Za-z0-9_]*|workingdirectory|verb|rs[A-Za-z0-9_]*|redirect[A-Za-z0-9_]*|windowstyle|w|cred[A-Za-z0-9_]*)$").is_match(a.as_bytes()) {
            i += 1;
        } else if !a.starts_with('-') {
            rest.push(a.clone());
        }
        i += 1;
    }
    let mut line = words;
    line.extend(rest);
    let quoted = is_shell(&base(at(&line, 0).unwrap_or("")));
    line.iter()
        .enumerate()
        .map(|(i, w)| if quoted && i > 0 && w.chars().any(is_js_space) { format!("'{}'", w.replace('\'', "''")) } else { w.clone() })
        .collect::<Vec<_>>()
        .join(" ")
}

enum IcmTarget {
    Dynamic,
    File(String),
    Nothing,
}

fn icm_target(given: &[String], seg: &Seg) -> IcmTarget {
    let words = ps_split_named(given);
    let value = rx!(r"(?i-u)^-(cn|comp[A-Za-z0-9_]*|cred[A-Za-z0-9_]*|cert[A-Za-z0-9_]*|port|arg[A-Za-z0-9_]*|sess[A-Za-z0-9_]*|inp[A-Za-z0-9_]*|thr[A-Za-z0-9_]*|job[A-Za-z0-9_]*|conf[A-Za-z0-9_]*|conn[A-Za-z0-9_]*|uri|app[A-Za-z0-9_]*|auth[A-Za-z0-9_]*|vm[A-Za-z0-9_]*|cont[A-Za-z0-9_]*|host[A-Za-z0-9_]*|user[A-Za-z0-9_]*|key[A-Za-z0-9_]*|subs[A-Za-z0-9_]*|opt[A-Za-z0-9_]*)$");
    let file = rx!(r"(?i-u)^-(f[A-Za-z0-9_]*|pspath)$");
    let code = rx!(r"(?i-u)^-(sc[A-Za-z0-9_]*|command)$");
    let mut i = 0;
    while i < words.len() {
        let a = &words[i];
        if value.is_match(a.as_bytes()) {
            i += 1;
        } else if file.is_match(a.as_bytes()) {
            return match at(&words, i + 1) {
                Some(f) if !ps_dynamic(f) => IcmTarget::File(f.to_string()),
                _ => IcmTarget::Dynamic,
            };
        } else if code.is_match(a.as_bytes()) {
            i += 1;
            match at(&words, i) {
                None => return if seg.opened_paren { IcmTarget::Dynamic } else { IcmTarget::Nothing },
                Some(c) if ps_dynamic(c) => return IcmTarget::Dynamic,
                _ => {}
            }
        } else if !a.starts_with('-') && ps_dynamic(a) {
            return IcmTarget::Dynamic;
        }
        i += 1;
    }
    if seg.opened_paren && !words.last().is_some_and(|w| w.starts_with('-')) {
        IcmTarget::Dynamic
    } else {
        IcmTarget::Nothing
    }
}

fn runs_code(code: &str) -> bool {
    let b = code.as_bytes();
    if rx!(format!(r"(?i-u)\[{WS}*(?:(?:system\.)?management\.automation\.)?scriptblock{WS}*\]{WS}*::{WS}*create\b")).is_match(b) {
        return true;
    }
    // (?<!\})\.\s*invoke(?:returnasis)?\s*\(
    rx!(format!(r"(?i-u)\.{WS}*invoke(?:returnasis)?{WS}*\(")).find_iter(b).any(|m| m.start() == 0 || b[m.start() - 1] != b'}')
}

fn is_ps_compound(w: &str) -> bool {
    matches!(w, "if" | "elseif" | "else" | "foreach" | "for" | "while" | "do" | "until" | "try" | "catch" | "finally" | "switch" | "trap" | "return" | "throw" | "exit" | "begin" | "process" | "end" | "clean" | "parallel" | "sequence" | "inlinescript")
}

fn ps_bare(words: &[String]) -> (Vec<String>, bool) {
    let mut argv = words.to_vec();
    let mut dotted = false;
    let lone = rx!(r"(?-u)^(?:\[[^\]]+\])*\$[A-Za-z0-9_:.\[\]]+$");
    let op = rx!(r"(?-u)^[-+*/%]?=$");
    let glued_re = rx!(r"(?-u)^(?:\[[^\]]+\])*\$[A-Za-z0-9_:.\[\]]+(?:[-+*/%]?=)(.*)$");
    loop {
        let w = at(&argv, 0).unwrap_or("").to_string();
        let lower = w.to_lowercase();
        if w == "." {
            dotted = true;
            argv.remove(0);
        } else if w.starts_with(".$") {
            dotted = true;
            argv[0] = w[1..].to_string();
        } else if is_ps_compound(&lower) {
            argv.remove(0);
        } else if matches!(lower.as_str(), "function" | "filter" | "workflow" | "class") {
            argv.drain(..2.min(argv.len()));
        } else if lone.is_match(w.as_bytes()) && op.is_match(at(&argv, 1).unwrap_or("").as_bytes()) {
            argv.drain(..2.min(argv.len()));
        } else {
            let glued = glued_re.captures(w.as_bytes()).filter(|c| !has_line_end(&String::from_utf8_lossy(c.get(1).unwrap().as_bytes())));
            match glued {
                None => return (argv, dotted),
                Some(c) => {
                    let tail = String::from_utf8_lossy(c.get(1).unwrap().as_bytes()).into_owned();
                    if tail.is_empty() {
                        argv.remove(0);
                    } else {
                        argv[0] = tail;
                    }
                }
            }
        }
    }
}

fn iex_code(args: &[String], seg: &Seg) -> Option<String> {
    if seg.from.is_some() {
        return None;
    }
    let mut rest = args.to_vec();
    let re = rx!(r"(?i-u)^-c[a-z]*(?::(.*))?$");
    let first = at(&rest, 0).unwrap_or("").to_string();
    let named = re.captures(first.as_bytes()).filter(|c| c.get(1).is_none_or(|m| !has_line_end(&String::from_utf8_lossy(m.as_bytes()))));
    if let Some(c) = named {
        match c.get(1).map(|m| String::from_utf8_lossy(m.as_bytes()).into_owned()).filter(|t| !t.is_empty()) {
            Some(t) => rest[0] = t,
            None => {
                rest.remove(0);
            }
        }
    } else if first.starts_with('-') {
        return None;
    }
    let code = rest.join(" ");
    if !code.is_empty() && !ps_dynamic(&code) {
        Some(code)
    } else {
        None
    }
}

enum NestedStep {
    None,
    Value(Option<Nested>),
}

fn judge_windows_dialect(command: &str, ctx: &Ctx, depth: u32, dialect: Dialect) -> R<Verdict> {
    let (text, subs) = if dialect == Ps {
        let s = ps_subexpressions(command)?;
        (s.text, s.subs)
    } else {
        (command.to_string(), Vec::new())
    };
    let segs = if dialect == Ps { ps_segments(&text) } else { cmd_segments(&text) };
    let scan = if subs.is_empty() { command } else { text.as_str() };
    if !segs.iter().all(|s| is_read_only(&base(at(&s.argv, 0).unwrap_or("")))) && drives_input(scan) {
        return Ok(refuse());
    }
    let mut seen: HashSet<usize> = HashSet::new();
    let mut cwd = ctx.cwd.clone();
    let mut cwd_known = !ctx.cwd_unknown;
    let mut pending = Allow;
    macro_rules! take {
        ($v:expr) => {{
            let v: Verdict = $v;
            if matches!(v, Ask { .. }) && pending == Allow {
                pending = v;
            }
        }};
    }
    let here = |cwd: &str, known: bool| {
        let mut c = ctx.clone();
        c.cwd = cwd.to_string();
        c.cwd_unknown = !known;
        c
    };
    if dialect == Ps && rx!(r"(?i-u)\[(System\.)?IO\.(File|Directory)\]::Delete\b|\bFileSystem\]::Delete(File|Directory)\b").is_match(text.as_bytes()) {
        let named = rx!(r#"(?-u)['"]((?:[A-Za-z]:[\\/]|/|~[\\/])[^'"\n]+)['"]"#).is_match(text.as_bytes());
        take!(if named { judge_code_delete(&text, command, ctx, &cwd, dialect, false)? } else { ask_delete(&[], command, ctx)? });
    }
    if dialect == Ps && runs_code(&ps_code_only(&text)) {
        take!(ask_dynamic(command)?);
    }
    let mut saw_invoke_command = false;
    if dialect == Cmd {
        let inner_text = r"(?:[^\n\r\xE2]|\xE2(?:[^\x80]|\x80[^\xA8\xA9]))*?";
        let re = rx!(format!(r"(?i-u)\bfor{WS}+/f\b[^(\n]*\({WS}*(?:'({inner_text})'|`({inner_text})`){WS}*\)"));
        for caps in re.captures_iter(text.as_bytes()) {
            let m = caps.get(1).or_else(|| caps.get(2)).unwrap();
            let inner_cmd = String::from_utf8_lossy(m.as_bytes()).into_owned();
            let inner = if depth >= 3 { ask_delete(&[], command, ctx)? } else { judge_shell(&inner_cmd, ctx, depth + 1, Cmd)? };
            if matches!(inner, Refuse(_)) {
                return Ok(inner);
            }
            take!(inner);
        }
    }
    for seg in &segs {
        let lifted = judge_substitutions(&seg.argv, &subs, &mut seen, command, &here(&cwd, cwd_known), depth, dialect)?;
        if matches!(lifted, Refuse(_)) {
            return Ok(lifted);
        }
        take!(lifted);
        let (argv, dotted) = if dialect == Ps { ps_bare(&seg.argv) } else { (cmd_bare(&seg.argv), false) };
        let is_ps = dialect == Ps;
        if seg.computed || (is_ps && !argv.is_empty() && (seg.call || dotted) && ps_dynamic(&argv[0])) {
            take!(ask_dynamic(command)?);
            continue;
        }
        if argv.is_empty() {
            continue;
        }
        if is_ps && saw_invoke_command && argv[0].starts_with('-') {
            if matches!(icm_target(&argv, seg), IcmTarget::Dynamic) {
                take!(ask_dynamic(command)?);
            }
            continue;
        }
        let p = base(&argv[0]);
        let args = &argv[1..];
        if is_cd(&p) {
            let target = if is_ps {
                ps_paths(args).paths.first().cloned()
            } else {
                args.iter().find(|a| {
                    let b = a.as_bytes();
                    !(b.len() == 2 && b[0] == b'/' && b[1].is_ascii_alphabetic())
                }).cloned()
            };
            let Some(target) = target else { continue };
            match expand(&target, ctx, &cwd, dialect)? {
                None => cwd_known = false,
                Some(to) => cwd = resolve(&cwd, &to)?,
            }
            continue;
        }
        if p == "popd" {
            cwd_known = false;
            continue;
        }
        if is_input_program(&p) || (p == "nircmd" && is_nircmd_input(at(args, 0).unwrap_or(""))) {
            return Ok(refuse());
        }
        let mut nested = NestedStep::None;
        if is_ps_shell(&p) {
            nested = NestedStep::Value(powershell_payload(args, None)?);
        } else if p == "cmd" {
            nested = NestedStep::Value(cmd_payload(args));
        } else if is_shell(&p) {
            if let Some(i) = args.iter().position(|a| a == "-c") {
                nested = NestedStep::Value(Some(Nested::Text(Posix, at(args, i + 1).unwrap_or("").to_string())));
            }
        } else if is_ps && (p == "invoke-expression" || p == "iex") {
            match iex_code(args, seg) {
                None => {
                    take!(ask_dynamic(command)?);
                    continue;
                }
                Some(code) => nested = NestedStep::Value(Some(Nested::Text(Ps, code))),
            }
        } else if is_ps && (p == "invoke-command" || p == "icm") {
            saw_invoke_command = true;
            match icm_target(args, seg) {
                IcmTarget::Dynamic => {
                    take!(ask_dynamic(command)?);
                    continue;
                }
                IcmTarget::File(file) => nested = NestedStep::Value(Some(Nested::File(Ps, file))),
                IcmTarget::Nothing => {}
            }
        } else if is_ps && (p == "start-process" || p == "saps" || p == "start") {
            let line = start_process_line(args);
            if seg.opened_paren || ps_dynamic(&line) {
                take!(ask_dynamic(command)?);
                continue;
            }
            nested = NestedStep::Value(Some(Nested::Text(Ps, line)));
        } else if let Some(lang) = script_dialect(&argv[0]).filter(|_| looks_like_path(&argv[0], ctx)) {
            nested = NestedStep::Value(Some(Nested::File(lang, argv[0].clone())));
        }
        if let NestedStep::Value(n) = nested {
            let inner = judge_nested(n, command, &here(&cwd, cwd_known), &cwd, depth)?;
            if matches!(inner, Refuse(_)) {
                return Ok(inner);
            }
            take!(inner);
            continue;
        }
        if is_interpreter(&p) {
            let inline = args.iter().any(|a| a == "-c" || a == "-e");
            let script = if inline { None } else { script_arg(args) };
            let from_file = !inline && script.as_deref().is_some_and(|s| !s.is_empty());
            let code = if inline {
                args.join(" ")
            } else if let Some(s) = script.filter(|s| !s.is_empty()) {
                let e = expand(&s, ctx, &cwd, dialect)?.unwrap_or_else(|| s.clone());
                ctx.disk.read_file(&resolve(&cwd, &e)?).unwrap_or_default()
            } else {
                String::new()
            };
            if drives_input(&code) {
                return Ok(refuse());
            }
            if code_delete(&code) {
                take!(judge_code_delete(&code, command, ctx, &cwd, dialect, from_file)?);
            }
        }
        if pending != Allow {
            continue;
        }
        let del = if is_ps { ps_deletes(&argv, seg) } else { cmd_deletes(&argv) }.or_else(|| deletes(&argv, seg));
        if let Some(del) = del {
            take!(judge_delete(del, command, ctx, &cwd, cwd_known, dialect)?);
        }
    }
    let all: Vec<String> = (0..subs.len()).map(sub_word).collect();
    let rest = judge_substitutions(&all, &subs, &mut seen, command, &here(&cwd, cwd_known), depth, dialect)?;
    if matches!(rest, Refuse(_)) {
        return Ok(rest);
    }
    take!(rest);
    Ok(pending)
}

// ------------------------------------------------------------------ the real disk (Claude's hook)

const MAX_SCRIPT: u64 = 256 * 1024;

pub struct RealDisk {
    pub windows: bool,
}

/// `\\?\C:\x` -> `C:\x`, `\\?\UNC\s\x` -> `\\s\x`: what Node's realpath would say.
fn plain_windows(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = p.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        p.to_string()
    }
}

impl Disk for RealDisk {
    fn read_file(&self, path: &str) -> Option<String> {
        let native = if self.windows { native_windows_path(path)? } else { path.to_string() };
        if std::fs::metadata(&native).ok()?.len() > MAX_SCRIPT {
            return None;
        }
        Some(String::from_utf8_lossy(&std::fs::read(&native).ok()?).into_owned())
    }

    fn realpath(&self, path: &str) -> Option<Result<String, ()>> {
        if !self.windows {
            return Some(std::fs::canonicalize(path).map(|p| p.to_string_lossy().into_owned()).map_err(|_| ()));
        }
        let Some(native) = native_windows_path(path) else { return Some(Err(())) };
        Some(match std::fs::canonicalize(native) {
            Ok(p) => {
                let plain = plain_windows(&p.to_string_lossy());
                Ok(canon_windows_path(&plain, Posix, "c").unwrap_or(plain))
            }
            Err(_) => Err(()),
        })
    }
}

/// What the hook was told when Claude started: the same things server.ts works out.
pub struct HookContext {
    pub workspace: String,
    pub home: String,
    pub temp_dirs: Vec<String>,
}

pub fn parse_hook_context(b64: &str) -> Option<HookContext> {
    let v: Value = serde_json::from_slice(&node_base64(b64)).ok()?;
    Some(HookContext {
        workspace: v["workspace"].as_str()?.to_string(),
        home: v["home"].as_str()?.to_string(),
        temp_dirs: v["tempDirs"].as_array()?.iter().map(|t| t.as_str().map(str::to_string)).collect::<Option<Vec<_>>>()?,
    })
}

/// What the hook decides by itself. None = ask Electron.
pub fn judge_hook(body: &[u8], hook: &HookContext) -> Option<Verdict> {
    if body.len() > 1024 * 1024 {
        return None;
    }
    let q: Value = serde_json::from_slice(body).ok()?;
    let tool = q.get("tool_name")?.as_str()?;
    let command = q.get("tool_input")?.get("command")?.as_str()?;
    if tool != "Bash" || command.is_empty() {
        return None;
    }
    let windows = cfg!(windows);
    let cwd = q.get("cwd").and_then(Value::as_str).filter(|c| !c.is_empty()).unwrap_or(&hook.workspace);
    let cwd = if windows { canon_windows_path(cwd, Posix, "c").unwrap_or_else(|| cwd.to_string()) } else { cwd.to_string() };
    // The folder was fixed when Claude started. A command from somewhere else is Electron's to judge, with today's answer.
    let (here, home_folder) = if windows { (cwd.to_lowercase(), hook.workspace.to_lowercase()) } else { (cwd.clone(), hook.workspace.clone()) };
    if here != home_folder && !here.starts_with(&format!("{}/", home_folder.trim_end_matches('/'))) {
        return None;
    }
    let disk = RealDisk { windows };
    let ctx = Ctx { cwd, workspace: hook.workspace.clone(), home: hook.home.clone(), temp_dirs: hook.temp_dirs.clone(), windows, cwd_unknown: false, disk: &disk };
    match judge_shell(command, &ctx, 0, Posix).ok()? {
        Ask { .. } => None,
        final_answer => Some(final_answer),
    }
}

/// The words Claude reads back, exactly what server.ts sends.
pub fn hook_answer(v: &Verdict) -> Vec<u8> {
    match v {
        Refuse(reason) => json!({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}).to_string().into_bytes(),
        _ => b"{}".to_vec(),
    }
}

// ------------------------------------------------------------------ guard-eval: TypeScript's tests replayed here

/// What TypeScript was told when it judged this command. Anything else asked for is a difference in itself.
struct Replay {
    has_read: bool,
    files: HashMap<String, Option<String>>,
    real: Option<HashMap<String, Option<String>>>,
    miss: std::cell::RefCell<Vec<String>>,
}

impl Disk for Replay {
    fn read_file(&self, path: &str) -> Option<String> {
        if !self.has_read {
            return None;
        }
        match self.files.get(path) {
            Some(v) => v.clone(),
            None => {
                self.miss.borrow_mut().push(format!("read {path}"));
                None
            }
        }
    }

    fn realpath(&self, path: &str) -> Option<Result<String, ()>> {
        let real = self.real.as_ref()?;
        // The "does it exist at all" probe of real_place.
        if path == "/" && !real.contains_key("/") {
            return Some(Err(()));
        }
        Some(match real.get(path) {
            Some(Some(v)) => Ok(v.clone()),
            Some(None) => Err(()),
            None => {
                self.miss.borrow_mut().push(format!("realpath {path}"));
                Err(())
            }
        })
    }
}

fn eval_one(line: &str) -> Value {
    let Ok(q) = serde_json::from_str::<Value>(line) else { return json!({"kind": "unsure", "why": "bad json"}) };
    let map = |key: &str| -> HashMap<String, Option<String>> { q[key].as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string))).collect()).unwrap_or_default() };
    let real = if q["hasRealpath"].as_bool() == Some(true) { Some(map("real")) } else { None };
    let disk = Replay { has_read: q["hasReadFile"].as_bool() == Some(true), files: map("files"), real, miss: Default::default() };
    let text = |key: &str| q[key].as_str().unwrap_or("").to_string();
    let ctx = Ctx {
        cwd: text("cwd"),
        workspace: text("workspace"),
        home: text("home"),
        temp_dirs: q["tempDirs"].as_array().map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        windows: q["platform"].as_str() == Some("win32"),
        cwd_unknown: q["cwdUnknown"].as_bool() == Some(true),
        disk: &disk,
    };
    let dialect = match q["dialect"].as_str() {
        Some("ps") => Ps,
        Some("cmd") => Cmd,
        _ => Posix,
    };
    let start = std::time::Instant::now();
    let answer = judge_shell(q["command"].as_str().unwrap_or(""), &ctx, 0, dialect);
    let us = start.elapsed().as_secs_f64() * 1e6;
    let mut out = match answer {
        Ok(Allow) => json!({"kind": "allow"}),
        Ok(Refuse(reason)) => json!({"kind": "refuse", "reason": reason}),
        Ok(Ask { title, detail }) => json!({"kind": "ask", "title": title, "detail": detail}),
        Err(Unsure(why)) => json!({"kind": "unsure", "why": why}),
    };
    let miss = disk.miss.into_inner();
    if !miss.is_empty() {
        out["miss"] = json!(miss);
    }
    if q["time"].as_bool() == Some(true) {
        out["us"] = json!(us);
    }
    out
}

/// One JSON request per stdin line, one answer per stdout line.
pub fn eval_server(_args: &[String]) -> Result<Vec<u8>, String> {
    use std::io::{BufRead, Write};
    let stdin = std::io::stdin();
    let mut stdout = std::io::BufWriter::new(std::io::stdout().lock());
    // Nesting is limited, but a big PowerShell script is a deep call chain on a small default stack.
    for line in stdin.lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        let answer = eval_one(&line);
        writeln!(stdout, "{answer}").and_then(|_| stdout.flush()).map_err(|e| e.to_string())?;
    }
    Ok(Vec::new())
}
