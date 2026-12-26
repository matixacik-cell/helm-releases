//! Readable text from HTML and spreadsheets, and cutting text into search chunks.
//!
//! A line-for-line port of src/main/knowledge/extract.ts, chunk.ts and browser/bin/web-lib.mjs (a test
//! compares them). The `regex` crate gives the same leftmost-first matches as those JavaScript patterns
//! but never backtracks, so an unclosed tag in a 50 MB page cannot make a pass quadratic.

use crate::js::{self, js_space};
use memchr::memchr;
use regex::bytes::{Captures, NoExpand, Regex, RegexBuilder};
use serde_json::json;
use std::borrow::Cow;
use std::io::Read;
use std::sync::OnceLock;

/// JavaScript's \s as UTF-8 bytes.
const WS: &str = r"(?:[\t\n\x0B\x0C\r ]|\xC2\xA0|\xE1\x9A\x80|\xE2\x80[\x80-\x8A\xA8\xA9\xAF]|\xE2\x81\x9F|\xE3\x80\x80|\xEF\xBB\xBF)";

fn rx(pattern: &str) -> Regex {
    RegexBuilder::new(pattern).unicode(false).dot_matches_new_line(true).size_limit(1 << 28).dfa_size_limit(1 << 28).build().expect("valid pattern")
}

/// `$WS` in a pattern is JavaScript's \s.
fn rxs(pattern: &str) -> Regex {
    rx(&pattern.replace("$WS", WS))
}

/// `.replace(/<[^>]+>/g, '')` without a regex: this runs on whole pages.
fn strip_tags(s: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    let mut pos = 0;
    let mut copied = 0;
    while let Some(n) = memchr(b'<', &s[pos..]) {
        let open = pos + n;
        let Some(m) = memchr(b'>', &s[open + 1..]) else { break };
        if m == 0 {
            // "<>" is not a tag; the next < may still start one.
            pos = open + 1;
            continue;
        }
        out.extend_from_slice(&s[copied..open]);
        pos = open + 1 + m + 1;
        copied = pos;
    }
    out.extend_from_slice(&s[copied..]);
    out
}

fn lossy(s: &[u8]) -> String {
    String::from_utf8_lossy(s).into_owned()
}

fn group<'a>(c: &Captures<'a>, n: usize) -> &'a [u8] {
    c.get(n).map_or(&b""[..], |m| m.as_bytes())
}

fn sub(re: &Regex, s: &[u8], with: &[u8]) -> Vec<u8> {
    re.replace_all(s, NoExpand(with)).into_owned()
}

fn utf16_len(s: &str) -> usize {
    if s.is_ascii() {
        return s.len();
    }
    s.chars().map(char::len_utf16).sum()
}

fn utf16_len_bytes(s: &[u8]) -> usize {
    String::from_utf8_lossy(s).chars().map(char::len_utf16).sum()
}

/// `.replace(/\s+/g, ' ').trim()`
fn squeeze(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut gap = false;
    for c in s.chars() {
        if js_space(c) {
            gap = true;
        } else {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            gap = false;
            out.push(c);
        }
    }
    out
}

/// `.replace(/[ \t ]+/g, ' ').trim()` for one line.
/// One line per input line, each `.replace(/[ \t ]+/g, ' ').trim()`.
/// `no_double_blank` drops an empty line that follows an empty line.
fn tidy_lines(text: &[u8], no_double_blank: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let mut line: Vec<u8> = Vec::new();
    let mut first = true;
    let mut previous_empty = false;
    let mut pos = 0;
    loop {
        let end = memchr(b'\n', &text[pos..]).map_or(text.len(), |n| pos + n);
        line.clear();
        let raw = &text[pos..end];
        let mut gap = false;
        let mut i = 0;
        while i < raw.len() {
            let b = raw[i];
            let width = if b == b' ' || b == b'\t' { 1 } else if b == 0xC2 && raw.get(i + 1) == Some(&0xA0) { 2 } else { 0 };
            if width > 0 {
                gap = true;
                i += width;
                continue;
            }
            if gap && !line.is_empty() {
                line.push(b' ');
            }
            gap = false;
            line.push(b);
            i += 1;
        }
        let needs_trim = line.first().is_some_and(|b| *b >= 0x80 || (9..=13).contains(b) || *b == b' ') || line.last().is_some_and(|b| *b >= 0x80 || (9..=13).contains(b) || *b == b' ');
        let clean: &[u8] = if needs_trim { js::trim(std::str::from_utf8(&line).unwrap_or("")).as_bytes() } else { &line };
        if !no_double_blank || !clean.is_empty() || !previous_empty {
            if !first {
                out.push(b'\n');
            }
            first = false;
            out.extend_from_slice(clean);
        }
        previous_empty = clean.is_empty();
        if end == text.len() {
            return out;
        }
        pos = end + 1;
    }
}

fn entity(name: &str, extra: bool) -> Option<&'static str> {
    Some(match name {
        "nbsp" => " ",
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "mdash" => "\u{2014}",
        "ndash" => "\u{2013}",
        "hellip" => "\u{2026}",
        "rsquo" => "\u{2019}",
        "lsquo" => "\u{2018}",
        "rdquo" => "\u{201D}",
        "ldquo" => "\u{201C}",
        "copy" => "\u{A9}",
        "reg" => "\u{AE}",
        "trade" => "\u{2122}",
        "middot" => "\u{B7}",
        "bull" => "\u{2022}",
        "laquo" if extra => "\u{AB}",
        "raquo" if extra => "\u{BB}",
        _ => return None,
    })
}

/// `&name;`, `&#12;` or `&#x1f;` starting at `at`: the part between & and ;, and where it ends.
fn entity_at(s: &[u8], at: usize) -> Option<(&[u8], usize)> {
    let mut i = at + 1;
    match s.get(i)? {
        b'#' => {
            i += 1;
            if matches!(s.get(i), Some(b'x' | b'X')) && s.get(i + 1).is_some_and(u8::is_ascii_hexdigit) {
                i += 1;
                while s.get(i).is_some_and(u8::is_ascii_hexdigit) {
                    i += 1;
                }
            } else {
                let start = i;
                while s.get(i).is_some_and(u8::is_ascii_digit) {
                    i += 1;
                }
                if i == start {
                    return None;
                }
            }
        }
        c if c.is_ascii_alphabetic() => {
            while s.get(i).is_some_and(u8::is_ascii_alphabetic) {
                i += 1;
            }
        }
        _ => return None,
    }
    (s.get(i) == Some(&b';')).then(|| (&s[at + 1..i], i + 1))
}

fn decode_with(s: &[u8], mut number: impl FnMut(Option<u64>, &[u8]) -> Vec<u8>, extra: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    let (mut pos, mut copied) = (0, 0);
    while let Some(n) = memchr(b'&', &s[pos..]) {
        let at = pos + n;
        let Some((e, end)) = entity_at(s, at) else {
            pos = at + 1;
            continue;
        };
        out.extend_from_slice(&s[copied..at]);
        if e[0] == b'#' {
            out.extend(number(code_of(&lossy(e)), &s[at..end]));
        } else {
            match entity(&lossy(e).to_ascii_lowercase(), extra) {
                Some(t) => out.extend_from_slice(t.as_bytes()),
                None => out.extend_from_slice(&s[at..end]),
            }
        }
        pos = end;
        copied = end;
    }
    out.extend_from_slice(&s[copied..]);
    out
}

fn code_of(e: &str) -> Option<u64> {
    let digits = &e[1..];
    if digits.starts_with(['x', 'X']) {
        u64::from_str_radix(&digits[1..], 16).ok()
    } else {
        digits.parse().ok()
    }
}

/// A code JavaScript could build but not print (half a surrogate pair) comes out as U+FFFD, as printing it would.
fn char_of(code: u64) -> char {
    u32::try_from(code).ok().and_then(char::from_u32).unwrap_or('\u{FFFD}')
}

/// extract.ts decodeHtml: a code past the end of Unicode becomes nothing.
fn decode_html(s: &[u8]) -> Vec<u8> {
    decode_with(
        s,
        |code, _| match code.filter(|n| *n <= 0x10FFFF) {
            Some(n) => char_of(n).to_string().into_bytes(),
            None => Vec::new(),
        },
        false,
    )
}

/// web-lib.mjs decodeEntities: a code out of range stays as written.
fn decode_entities(s: &[u8]) -> Vec<u8> {
    decode_with(
        s,
        |code, all| match code.filter(|n| *n > 0 && *n < 0x110000) {
            Some(n) => char_of(n).to_string().into_bytes(),
            None => all.to_vec(),
        },
        true,
    )
}

fn runs_of_newlines() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| rx(r"\n{3,}"))
}

fn input(args: &[String]) -> Result<Vec<u8>, String> {
    if let Some(at) = args.iter().position(|a| a == "--file") {
        let path = args.get(at + 1).ok_or("--file needs a path")?;
        return std::fs::read(path).map_err(|e| e.to_string());
    }
    let mut buf = Vec::new();
    std::io::stdin().read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

fn title_and_markdown(title: String, markdown: String) -> Vec<u8> {
    serde_json::to_vec(&json!({ "title": title, "markdown": markdown })).unwrap_or_default()
}

/// What a pass does with the `<` it is looking at.
enum Step {
    /// No match here: try the next `<`.
    Skip,
    /// No match here or anywhere after.
    Stop,
    /// Replace everything up to `end` with these bytes.
    Replace(usize, Vec<u8>),
    /// A match that stays as it is.
    Keep(usize),
}

/// One regex-style replace pass, driven by `<` positions: what `replace_all` did, in a fraction of the time.
fn scan_tags(s: Vec<u8>, mut at: impl FnMut(&[u8], usize) -> Step) -> Vec<u8> {
    let mut out: Option<Vec<u8>> = None;
    let (mut pos, mut copied) = (0, 0);
    while let Some(n) = memchr(b'<', &s[pos..]) {
        let open = pos + n;
        match at(&s, open) {
            Step::Skip => pos = open + 1,
            Step::Stop => break,
            Step::Keep(end) => pos = end,
            Step::Replace(end, with) => {
                let o = out.get_or_insert_with(|| Vec::with_capacity(s.len()));
                o.extend_from_slice(&s[copied..open]);
                o.extend_from_slice(&with);
                pos = end;
                copied = end;
            }
        }
    }
    match out {
        Some(mut o) => {
            o.extend_from_slice(&s[copied..]);
            o
        }
        None => s,
    }
}

fn starts_ci(s: &[u8], at: usize, lit: &[u8]) -> bool {
    s.get(at..at + lit.len()).is_some_and(|w| w.eq_ignore_ascii_case(lit))
}

/// Where the next `lit` (which starts with `<`) begins, ignoring ASCII case.
fn find_close(s: &[u8], from: usize, lit: &[u8]) -> Option<usize> {
    let mut pos = from;
    while let Some(n) = memchr(b'<', s.get(pos..)?) {
        if starts_ci(s, pos + n, lit) {
            return Some(pos + n);
        }
        pos += n + 1;
    }
    None
}

/// Bytes taken by one JavaScript \s character at `at`, or 0.
fn space_at(s: &[u8], at: usize) -> usize {
    match s.get(at) {
        Some(9..=13 | 32) => 1,
        Some(0xC2) if s.get(at + 1) == Some(&0xA0) => 2,
        Some(0xE1) if s.get(at + 1..at + 3) == Some(&[0x9A, 0x80]) => 3,
        Some(0xE2) => match (s.get(at + 1), s.get(at + 2)) {
            (Some(0x80), Some(0x80..=0x8A | 0xA8 | 0xA9 | 0xAF)) | (Some(0x81), Some(0x9F)) => 3,
            _ => 0,
        },
        Some(0xE3) if s.get(at + 1..at + 3) == Some(&[0x80, 0x80]) => 3,
        Some(0xEF) if s.get(at + 1..at + 3) == Some(&[0xBB, 0xBF]) => 3,
        _ => 0,
    }
}

/// After `<tag` at `open`: where `(?:\s|>)` ends, if it is there.
fn after_name(s: &[u8], open: usize, name: &[u8]) -> Option<usize> {
    if !starts_ci(s, open + 1, name) {
        return None;
    }
    let at = open + 1 + name.len();
    if s.get(at) == Some(&b'>') {
        return Some(at + 1);
    }
    match space_at(s, at) {
        0 => None,
        n => Some(at + n),
    }
}

/// The span of the first `<name(\s|>)...</name>` from `open` on, for `closing` = `</name>`.
fn pair_end(s: &[u8], open: usize, name: &[u8], closing: &[u8]) -> Result<Option<usize>, ()> {
    let Some(body) = after_name(s, open, name) else { return Ok(None) };
    match find_close(s, body, closing) {
        Some(c) => Ok(Some(c + closing.len())),
        None => Err(()),
    }
}

/// `(?i)<name(?:\s|>).*?</name>` -> `with`
fn strip_pairs(s: Vec<u8>, name: &str, with: &[u8]) -> Vec<u8> {
    let closing = format!("</{name}>").into_bytes();
    scan_tags(s, |t, open| match pair_end(t, open, name.as_bytes(), &closing) {
        Ok(Some(end)) => Step::Replace(end, with.to_vec()),
        Ok(None) => Step::Skip,
        Err(()) => Step::Stop,
    })
}

/// The first `<name(\s|>)...</name>`, or with `greedy` through the last `</name>`.
fn first_pair<'a>(s: &'a [u8], name: &str, greedy: bool) -> Option<&'a [u8]> {
    let closing = format!("</{name}>").into_bytes();
    let mut pos = 0;
    while let Some(n) = memchr(b'<', s.get(pos..)?) {
        let open = pos + n;
        if let Some(body) = after_name(s, open, name.as_bytes()) {
            if greedy {
                let mut last = None;
                let mut from = body;
                while let Some(c) = find_close(s, from, &closing) {
                    last = Some(c);
                    from = c + 1;
                }
                return last.map(|c| &s[open..c + closing.len()]);
            }
            return find_close(s, body, &closing).map(|c| &s[open..c + closing.len()]);
        }
        pos = open + 1;
    }
    None
}

/// `(?i)<name[^>]*>(.*?)</name>` -> whatever `f` makes of the inner text.
fn content_pairs(s: Vec<u8>, name: &str, mut f: impl FnMut(&[u8]) -> Vec<u8>) -> Vec<u8> {
    let closing = format!("</{name}>").into_bytes();
    let open_lit = format!("<{name}").into_bytes();
    scan_tags(s, |t, open| {
        if !starts_ci(t, open, &open_lit) {
            return Step::Skip;
        }
        let Some(gt) = memchr(b'>', &t[open..]) else { return Step::Stop };
        let body = open + gt + 1;
        match find_close(t, body, &closing) {
            Some(c) => Step::Replace(c + closing.len(), f(&t[body..c])),
            None => Step::Stop,
        }
    })
}

/// `(?i)<h([1-6])[^>]*>(.*?)</h\1>`
fn headings_fast(s: Vec<u8>) -> Vec<u8> {
    let mut none_left = [false; 7];
    scan_tags(s, |t, open| {
        if !matches!(t.get(open + 1), Some(b'h' | b'H')) {
            return Step::Skip;
        }
        let Some(level @ 1..=6) = t.get(open + 2).filter(|b| b.is_ascii_digit()).map(|b| (b - b'0') as usize) else { return Step::Skip };
        if none_left[level] {
            return Step::Skip;
        }
        let Some(gt) = memchr(b'>', &t[open..]) else { return Step::Stop };
        let body = open + gt + 1;
        let closing = [b'<', b'/', b'h', b'0' + level as u8, b'>'];
        match find_close(t, body, &closing) {
            Some(c) => Step::Replace(c + closing.len(), format!("\n\n{} {}\n\n", "#".repeat(level), squeeze(&lossy(&strip_tags(&t[body..c])))).into_bytes()),
            None => {
                none_left[level] = true;
                Step::Skip
            }
        }
    })
}

/// `(?i)<li[^>]*>` and friends: an opening that must be followed by a `>` somewhere.
fn until_gt(s: Vec<u8>, matches_here: impl Fn(&[u8], usize) -> bool, with: &[u8]) -> Vec<u8> {
    scan_tags(s, |t, open| {
        if !matches_here(t, open) {
            return Step::Skip;
        }
        match memchr(b'>', &t[open..]) {
            Some(gt) => Step::Replace(open + gt + 1, with.to_vec()),
            None => Step::Stop,
        }
    })
}

const BLOCK_TAGS: [&[u8]; 18] = [b"p", b"div", b"section", b"tr", b"ul", b"ol", b"table", b"blockquote", b"dl", b"dt", b"dd", b"figure", b"figcaption", b"header", b"main", b"article", b"", b""];

/// extract.ts htmlToMarkdown
pub fn html_md(args: &[String]) -> Result<Vec<u8>, String> {
    let (title, markdown) = page_text(input(args)?);
    Ok(title_and_markdown(title, markdown))
}

fn into_text(bytes: Vec<u8>) -> Vec<u8> {
    match String::from_utf8(bytes) {
        Ok(s) => s.into_bytes(),
        Err(e) => lossy(e.as_bytes()).into_bytes(),
    }
}

fn page_text(raw: Vec<u8>) -> (String, String) {
    let html = into_text(raw);
    let found = rxs(r#"(?i)<meta$WS[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']"#)
        .captures(&html)
        .or_else(|| rx("(?i)<title[^>]*>(.*?)</title>").captures(&html))
        .or_else(|| rx("(?i)<h1[^>]*>(.*?)</h1>").captures(&html));
    let raw_title = found.as_ref().map_or(&b""[..], |c| group(c, 1));
    let title = squeeze(&lossy(&decode_html(&strip_tags(raw_title))));
    drop(found);

    let comment = rx("<!--.*?-->");
    let mut s = if memmem(&html, b"<!--") { comment.replace_all(&html, NoExpand(b"")).into_owned() } else { html };
    for tag in ["script", "style", "noscript", "svg", "template", "iframe", "nav", "footer", "aside", "form", "button", "select", "head"] {
        s = strip_pairs(s, tag, b" ");
    }
    // The main content: the biggest <article>, else <main>, else <body>.
    let mut best: Option<(usize, usize, usize)> = None;
    {
        let closing = b"</article>";
        let mut pos = 0;
        while let Some(n) = memchr(b'<', &s[pos..]) {
            let open = pos + n;
            match pair_end(&s, open, b"article", closing) {
                Ok(Some(end)) => {
                    let size = utf16_len_bytes(&s[open..end]);
                    if best.is_none_or(|(b, _, _)| size > b) {
                        best = Some((size, open, end));
                    }
                    pos = end;
                }
                Ok(None) => pos = open + 1,
                Err(()) => break,
            }
        }
    }
    let chosen = match best {
        Some((_, a, b)) => Some(s[a..b].to_vec()),
        None => first_pair(&s, "main", false).or_else(|| first_pair(&s, "body", true)).map(<[u8]>::to_vec),
    };
    if let Some(c) = chosen {
        s = c;
    }
    let h1 = rxs("(?i)<h1(?:$WS|>)");
    s = scan_tags(s, |t, open| match pair_end(t, open, b"header", b"</header>") {
        Ok(Some(end)) => {
            if h1.is_match(&t[open..end]) {
                Step::Keep(end)
            } else {
                Step::Replace(end, b" ".to_vec())
            }
        }
        Ok(None) => Step::Skip,
        Err(()) => Step::Stop,
    });
    s = content_pairs(s, "pre", |inner| {
        let mut out = b"\n\n```\n".to_vec();
        out.extend(decode_html(&strip_tags(inner)));
        out.extend_from_slice(b"\n```\n\n");
        out
    });
    s = headings_fast(s);
    s = until_gt(s, |t, open| starts_ci(t, open, b"<li"), b"\n- ");
    s = scan_tags(s, |t, open| if starts_ci(t, open, b"</td>") || starts_ci(t, open, b"</th>") { Step::Replace(open + 5, b" | ".to_vec()) } else { Step::Skip });
    s = scan_tags(s, |t, open| {
        if !starts_ci(t, open, b"<br") {
            return Step::Skip;
        }
        let mut i = open + 3;
        loop {
            let n = space_at(t, i);
            if n == 0 {
                break;
            }
            i += n;
        }
        if t.get(i) == Some(&b'/') {
            i += 1;
        }
        if t.get(i) == Some(&b'>') { Step::Replace(i + 1, b"\n".to_vec()) } else { Step::Skip }
    });
    s = until_gt(
        s,
        |t, open| {
            let at = if t.get(open + 1) == Some(&b'/') { open + 2 } else { open + 1 };
            BLOCK_TAGS.iter().any(|name| !name.is_empty() && starts_ci(t, at, name))
        },
        b"\n\n",
    );
    s = content_pairs(s, "code", |inner| {
        let mut out = b"`".to_vec();
        out.extend(strip_tags(inner));
        out.push(b'`');
        out
    });
    let s = strip_tags(&s);
    let lines = tidy_lines(&decode_html(&s), false);
    let no_empty_items = sub(&rx(r"(?:\n- )+(?:\n|\z)"), &lines, b"\n");
    let squeezed = sub(runs_of_newlines(), &no_empty_items, b"\n\n");
    (title, js::trim(&lossy(&squeezed)).to_string())
}

fn memmem(s: &[u8], what: &[u8]) -> bool {
    memchr::memmem::find(s, what).is_some()
}

/// `<h1..6 ATTRS>text</hN>`: one alternative per level, because the regex crate has no \1.
fn headings(s: &[u8], attrs: &str) -> Vec<u8> {
    let pattern = (1..=6).map(|n| format!("<h{n}{attrs}>(.*?)</h{n}>")).collect::<Vec<_>>().join("|");
    rx(&format!("(?i){pattern}"))
        .replace_all(s, |c: &Captures| -> Vec<u8> {
            let n = (1..=6).find(|n| c.get(*n).is_some()).unwrap_or(1);
            let text = squeeze(&lossy(&strip_tags(group(c, n))));
            format!("\n\n{} {}\n\n", "#".repeat(n), text).into_bytes()
        })
        .into_owned()
}

fn alternatives(tags: &[&str], close: bool) -> String {
    tags.iter().map(|t| if close { format!(r"<{t}\b.*?</{t}>") } else { format!(r"<{t}\b") }).collect::<Vec<_>>().join("|")
}

/// web-lib.mjs pickBlock: the longest inner HTML holding enough text.
fn pick_block(html: &[u8], tag: &str) -> Option<Vec<u8>> {
    let mut best: Option<(usize, &[u8])> = None;
    for c in rx(&format!(r"(?i)<{tag}\b[^>]*>(.*?)</{tag}>")).captures_iter(html) {
        let inner = group(&c, 1);
        if utf16_len(js::trim(&lossy(&strip_tags(inner)))) > 400 {
            let n = utf16_len_bytes(inner);
            if best.is_none_or(|(size, _)| n > size) {
                best = Some((n, inner));
            }
        }
    }
    best.map(|(_, inner)| inner.to_vec())
}

/// web-lib.mjs htmlToMarkdown
pub fn html_web(args: &[String]) -> Result<Vec<u8>, String> {
    let at = args.iter().position(|a| a == "--base").ok_or("--base needs a url")?;
    let base = url::Url::parse(args.get(at + 1).ok_or("--base needs a url")?).ok();
    let raw = input(args)?;
    let html = lossy(&raw).into_bytes();
    Ok(web_markdown(&html, base.as_ref()))
}

fn web_markdown(html: &[u8], base: Option<&url::Url>) -> Vec<u8> {
    let title_raw = rx("(?i)<title[^>]*>(.*?)</title>").captures(html).map_or(Vec::new(), |c| group(&c, 1).to_vec());
    let title = lossy(&decode_entities(squeeze(&lossy(&title_raw)).as_bytes()));
    let mut h = sub(&rx("<!--.*?-->"), html, b"");
    h = sub(&rx(&format!("(?i){}", alternatives(&["script", "style", "noscript", "svg", "template", "iframe", "head", "canvas", "select", "button"], true))), &h, b"");
    match pick_block(&h, "article").or_else(|| pick_block(&h, "main")) {
        Some(main) => h = main,
        None => {
            let body = rx(r"(?i)<body\b[^>]*>(.*)</body>").captures(&h).map(|c| group(&c, 1).to_vec());
            if let Some(b) = body {
                h = b;
            }
            h = sub(&rx(&format!("(?i){}", alternatives(&["nav", "footer", "header", "aside", "form"], true))), &h, b"");
        }
    }
    h = rx(r"(?i)<pre\b[^>]*>(.*?)</pre>")
        .replace_all(&h, |c: &Captures| -> Vec<u8> {
            let code = lossy(&decode_entities(&strip_tags(group(c, 1))));
            format!("\n\n```\n{}\n```\n\n", js::trim(&code)).into_bytes()
        })
        .into_owned();
    h = rx(r"(?i)<code\b[^>]*>(.*?)</code>")
        .replace_all(&h, |c: &Captures| -> Vec<u8> { format!("`{}`", js::trim(&lossy(&strip_tags(group(c, 1))))).into_bytes() })
        .into_owned();
    h = headings(&h, r"\b[^>]*");
    let javascript = rx("(?i)^javascript:");
    h = rxs(r#"(?i)<a\b[^>]*href$WS*=$WS*("([^"]*)"|'([^']*)')[^>]*>(.*?)</a>"#)
        .replace_all(&h, |c: &Captures| -> Vec<u8> {
            let href = c.get(2).or_else(|| c.get(3)).map_or(&b""[..], |m| m.as_bytes());
            let text = squeeze(&lossy(&strip_tags(group(c, 4))));
            if text.is_empty() {
                return Vec::new();
            }
            if href.is_empty() || href[0] == b'#' || javascript.is_match(href) {
                return text.into_bytes();
            }
            let absolute = base.and_then(|b| b.join(&lossy(&decode_entities(href))).ok());
            match absolute {
                Some(u) => format!("[{text}]({u})").into_bytes(),
                None => text.into_bytes(),
            }
        })
        .into_owned();
    h = rxs(r#"(?i)<img\b[^>]*alt$WS*=$WS*"([^"]+)"[^>]*>"#)
        .replace_all(&h, |c: &Captures| -> Vec<u8> {
            let alt = lossy(group(c, 1));
            let alt = js::trim(&alt);
            if alt.is_empty() { Vec::new() } else { format!("(image: {alt})").into_bytes() }
        })
        .into_owned();
    h = sub(&rx(r"(?i)<li\b[^>]*>"), &h, b"\n- ");
    h = sub(&rx(r"(?i)<(?:br|hr)\b[^>]*>"), &h, b"\n");
    h = sub(&rx(r"(?i)</(?:p|div|section|tr|ul|ol|table|blockquote|dl|dd|dt|h[0-9])>"), &h, b"\n");
    h = sub(&rx(r"(?i)<(?:p|div|section|tr|ul|ol|table|blockquote)\b[^>]*>"), &h, b"\n");
    h = sub(&rx(r"(?i)<(?:td|th)\b[^>]*>"), &h, b" | ");
    h = strip_tags(&h);
    let lines = tidy_lines(&decode_entities(&h), true);
    let squeezed = sub(runs_of_newlines(), &lines, b"\n\n");
    title_and_markdown(title, js::trim(&lossy(&squeezed)).to_string())
}

fn safe_char(code: Option<u64>) -> String {
    match code.filter(|n| *n <= 0x10FFFF) {
        Some(n) => char_of(n).to_string(),
        None => String::new(),
    }
}

/// extract.ts decodeXml
fn decode_xml(s: &[u8]) -> Vec<u8> {
    static HEX: OnceLock<Regex> = OnceLock::new();
    static DEC: OnceLock<Regex> = OnceLock::new();
    let mut out = s.to_vec();
    for (from, to) in [(&b"&lt;"[..], &b"<"[..]), (b"&gt;", b">"), (b"&quot;", b"\""), (b"&apos;", b"'")] {
        if out.windows(from.len()).any(|w| w == from) {
            out = replace_bytes(&out, from, to);
        }
    }
    let hex = HEX.get_or_init(|| rx("(?i)&#x([0-9a-f]+);"));
    out = hex.replace_all(&out, |c: &Captures| safe_char(u64::from_str_radix(&lossy(group(c, 1)), 16).ok()).into_bytes()).into_owned();
    let dec = DEC.get_or_init(|| rx("&#([0-9]+);"));
    out = dec.replace_all(&out, |c: &Captures| safe_char(lossy(group(c, 1)).parse().ok()).into_bytes()).into_owned();
    replace_bytes(&out, b"&amp;", b"&")
}

fn replace_bytes(s: &[u8], from: &[u8], to: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i..].starts_with(from) {
            out.extend_from_slice(to);
            i += from.len();
        } else {
            out.push(s[i]);
            i += 1;
        }
    }
    out
}

/// knowledge/zip.ts readZip, keeping only the entries `wanted` picks, in the order they first appear.
fn read_zip(buf: &[u8], wanted: impl Fn(&str) -> bool) -> Result<Vec<(String, Vec<u8>)>, String> {
    let u16_at = |i: usize| buf.get(i..i + 2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize);
    let u32_at = |i: usize| buf.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    if buf.len() < 22 {
        return Err("not a zip file".into());
    }
    let min = buf.len().saturating_sub(65_557);
    let eocd = (min..=buf.len() - 22).rev().find(|i| u32_at(*i) == Some(0x0605_4b50)).ok_or("not a zip file")?;
    let count = u16_at(eocd + 10).ok_or("broken zip")?;
    let mut p = u32_at(eocd + 16).ok_or("broken zip")?;
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    for _ in 0..count {
        if u32_at(p) != Some(0x0201_4b50) || p + 46 > buf.len() {
            return Err("broken zip directory".into());
        }
        let method = u16_at(p + 10).ok_or("broken zip")?;
        let size = u32_at(p + 20).ok_or("broken zip")?;
        let name_len = u16_at(p + 28).ok_or("broken zip")?;
        let extra = u16_at(p + 30).ok_or("broken zip")?;
        let comment = u16_at(p + 32).ok_or("broken zip")?;
        let local = u32_at(p + 42).ok_or("broken zip")?;
        let name = lossy(buf.get(p + 46..p + 46 + name_len).ok_or("broken zip")?);
        p += 46 + name_len + extra + comment;
        if name.ends_with('/') || !wanted(&name) {
            continue;
        }
        if u32_at(local) != Some(0x0403_4b50) {
            return Err("broken zip entry".into());
        }
        let start = local + 30 + u16_at(local + 26).ok_or("broken zip")? + u16_at(local + 28).ok_or("broken zip")?;
        let raw = &buf[start.min(buf.len())..(start + size).min(buf.len())];
        let data = match method {
            0 => raw.to_vec(),
            8 => miniz_oxide::inflate::decompress_to_vec_with_limit(raw, 1 << 31).map_err(|_| "bad deflate data".to_string())?,
            other => return Err(format!("unsupported zip compression ({other})")),
        };
        match out.iter_mut().find(|(n, _)| *n == name) {
            Some(slot) => slot.1 = data,
            None => out.push((name, data)),
        }
    }
    Ok(out)
}

fn digits_before_xml(name: &str) -> f64 {
    let stem = name.strip_suffix(".xml").unwrap_or("");
    let at = stem.rfind(|c: char| !c.is_ascii_digit()).map_or(0, |i| i + 1);
    stem[at..].parse().unwrap_or(0.0)
}

fn is_sheet(name: &str) -> bool {
    name.strip_prefix("xl/worksheets/sheet").and_then(|r| r.strip_suffix(".xml")).is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
}

/// extract.ts xlsxToText
pub fn xlsx(args: &[String]) -> Result<Vec<u8>, String> {
    let text = xlsx_text(args.first().ok_or("xlsx needs a file")?)?;
    serde_json::to_vec(&json!({ "text": text })).map_err(|e| e.to_string())
}

fn xlsx_text(path: &str) -> Result<String, String> {
    let buf = std::fs::read(path).map_err(|e| e.to_string())?;
    let mut files = read_zip(&buf, |n| n == "xl/sharedStrings.xml" || n == "xl/workbook.xml" || is_sheet(n))?;
    let text_of = rxs(r"<t(?:$WS[^>]*)?>([^<]*)</t>");
    let get = |files: &[(String, Vec<u8>)], name: &str| files.iter().find(|(n, _)| n == name).map(|(_, d)| lossy(d).into_bytes()).unwrap_or_default();
    let shared_xml = get(&files, "xl/sharedStrings.xml");
    let shared: Vec<Vec<u8>> = rx("<si>(.*?)</si>")
        .captures_iter(&shared_xml)
        .map(|m| text_of.captures_iter(group(&m, 1)).flat_map(|t| decode_xml(group(&t, 1))).collect())
        .collect();
    let workbook = get(&files, "xl/workbook.xml");
    let names: Vec<Vec<u8>> = rxs(r#"<sheet$WS[^>]*name="([^"]*)""#).captures_iter(&workbook).map(|m| decode_xml(group(&m, 1))).collect();
    files.retain(|(n, _)| n.starts_with("xl/worksheets/"));
    files.sort_by(|a, b| digits_before_xml(&a.0).total_cmp(&digits_before_xml(&b.0)));
    if files.is_empty() {
        return Err("This spreadsheet has no sheets inside.".into());
    }
    let row_re = rxs(r"<row(?:$WS|>).*?</row>");
    let cell_re = rxs(r"<c$WS([^>]*?)(?:/>|>(.*?)</c>)");
    let v_re = rx("<v>([^<]*)</v>");
    let trailing = rxs(r"(?:$WS\|$WS)+\z");
    let mut sections: Vec<Vec<u8>> = Vec::with_capacity(files.len());
    for (i, (_, data)) in files.iter().enumerate() {
        let xml = lossy(data).into_bytes();
        let mut rows: Vec<Vec<u8>> = Vec::new();
        for row in row_re.find_iter(&xml) {
            let mut line: Vec<u8> = Vec::new();
            for (n, c) in cell_re.captures_iter(row.as_bytes()).enumerate() {
                if n > 0 {
                    line.extend_from_slice(b" | ");
                }
                let attrs = group(&c, 1);
                let inner = group(&c, 2);
                let v = v_re.captures(inner).map(|m| group(&m, 1).to_vec());
                if contains(attrs, br#"t="s""#) {
                    let at = v.as_ref().map_or(f64::NAN, |x| js::number(&lossy(x)));
                    if at >= 0.0 && at.fract() == 0.0 {
                        if let Some(s) = shared.get(at as usize) {
                            line.extend_from_slice(s);
                        }
                    }
                } else if contains(attrs, br#"t="inlineStr""#) {
                    if let Some(t) = text_of.captures(inner) {
                        line.extend(decode_xml(group(&t, 1)));
                    }
                } else if let Some(x) = v {
                    line.extend(decode_xml(&x));
                }
            }
            let line = sub(&trailing, &line, b"");
            if !js::trim(&lossy(&line)).is_empty() {
                rows.push(line);
            }
        }
        let mut section = b"## ".to_vec();
        match names.get(i) {
            Some(n) => section.extend_from_slice(n),
            None => section.extend_from_slice(format!("Sheet {}", i + 1).as_bytes()),
        }
        section.extend_from_slice(b"\n\n");
        section.extend(rows.join(&b'\n'));
        sections.push(section);
    }
    Ok(lossy(&sections.join(&b"\n\n"[..])))
}

fn contains(s: &[u8], what: &[u8]) -> bool {
    s.windows(what.len()).any(|w| w == what)
}

// ---------------------------------------------------------------- chunking (knowledge/chunk.ts)

const CHUNK_TARGET: usize = 1000;
const CHUNK_MAX: usize = 1600;

#[derive(Clone)]
struct Block<'a> {
    line: usize,
    text: Cow<'a, str>,
}

fn crlf_to_lf(text: &str) -> Cow<'_, str> {
    if memchr(b'\r', text.as_bytes()).is_some() {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

fn is_heading(l: &str) -> bool {
    if l.as_bytes().first() != Some(&b'#') {
        return false;
    }
    let hashes = l.bytes().take_while(|b| *b == b'#').count();
    (1..=6).contains(&hashes) && l[hashes..].chars().next().is_some_and(js_space)
}

fn is_fence(l: &str) -> bool {
    let b = l.as_bytes();
    if !matches!(b.first(), Some(b'`' | b'~' | 9..=13 | 32 | 0xC2.. )) {
        return false;
    }
    let t = l.trim_start_matches(js_space);
    t.starts_with("```") || t.starts_with("~~~")
}

fn is_blank(l: &str) -> bool {
    l.is_empty() || js::trim(l).is_empty()
}

/// Paragraph blocks (code fences stay whole). A block is a run of neighbouring lines, so it is a slice of the text.
fn blocks<'a>(clean: &'a str) -> Vec<Block<'a>> {
    let bytes = clean.as_bytes();
    let mut out = Vec::new();
    let mut run: Option<(usize, usize)> = None;
    let mut any = false;
    let mut start = 1;
    let mut fence = false;
    let flush = |run: &mut Option<(usize, usize)>, any: &mut bool, start: usize, out: &mut Vec<Block<'a>>| {
        if let Some((a, b)) = run.take() {
            if *any {
                out.push(Block { line: start, text: Cow::Borrowed(js::trim(&clean[a..b])) });
            }
        }
        *any = false;
    };
    let (mut pos, mut i) = (0, 0);
    loop {
        let end = memchr(b'\n', &bytes[pos..]).map_or(bytes.len(), |n| pos + n);
        let l = &clean[pos..end];
        if is_fence(l) {
            fence = !fence;
        }
        let blank = is_blank(l);
        let heading = !fence && is_heading(l);
        if heading || (!fence && blank) {
            flush(&mut run, &mut any, start, &mut out);
            if heading {
                out.push(Block { line: i + 1, text: Cow::Borrowed(js::trim(l)) });
            }
            start = i + 2;
        } else {
            if run.is_none() {
                start = i + 1;
            }
            run = Some((run.map_or(pos, |r| r.0), end));
            any |= !blank;
        }
        if end == bytes.len() {
            break;
        }
        pos = end + 1;
        i += 1;
    }
    flush(&mut run, &mut any, start, &mut out);
    out
}

/// `line.match(/[\s\S]{1,1000}/g)`. A character outside the BMP stays whole, where JavaScript would cut it in half.
fn pieces(l: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut start, mut units) = (0, 0);
    for (i, c) in l.char_indices() {
        if units + c.len_utf16() > CHUNK_TARGET {
            out.push(&l[start..i]);
            start = i;
            units = 0;
        }
        units += c.len_utf16();
    }
    out.push(&l[start..]);
    out
}

fn split_block<'a>(b: &'a Block<'a>, repeat_first: bool) -> Vec<Block<'a>> {
    let lines: Vec<&str> = b.text.split('\n').collect();
    let head = if repeat_first { lines[0] } else { "" };
    let head_len = utf16_len(head);
    let mut out = Vec::new();
    let mut cur: Vec<&str> = Vec::new();
    let mut size = 0;
    let mut start = b.line;
    for (i, l) in lines.iter().enumerate() {
        let parts = if utf16_len(l) > CHUNK_MAX { pieces(l) } else { vec![*l] };
        for p in parts {
            let n = utf16_len(p);
            if size + n > CHUNK_TARGET && !cur.is_empty() {
                out.push(Block { line: start, text: Cow::Owned(cur.join("\n")) });
                cur = if !head.is_empty() && i > 0 { vec![head] } else { Vec::new() };
                size = head_len;
                start = b.line + i;
            }
            cur.push(p);
            size += n + 1;
        }
    }
    if !cur.is_empty() {
        out.push(Block { line: start, text: Cow::Owned(cur.join("\n")) });
    }
    out
}

fn write_chunk(cur: &mut Vec<Block<'_>>, size: &mut usize, heading: &str, out: &mut Vec<u8>) {
    if cur.is_empty() {
        return;
    }
    use std::io::Write;
    let _ = write!(out, "{{\"line\":{},\"heading\":", cur[0].line);
    let _ = serde_json::to_writer(&mut *out, heading);
    out.extend_from_slice(b",\"text\":");
    if cur.len() == 1 {
        let _ = serde_json::to_writer(&mut *out, &*cur[0].text);
    } else {
        let mut text = String::with_capacity(cur.iter().map(|b| b.text.len() + 2).sum());
        for (i, b) in cur.iter().enumerate() {
            if i > 0 {
                text.push_str("\n\n");
            }
            text.push_str(&b.text);
        }
        let _ = serde_json::to_writer(&mut *out, &text);
    }
    out.extend_from_slice(b"}\n");
    cur.clear();
    *size = 0;
}

/// knowledge/chunk.ts chunkText: one JSON object per line.
fn chunks_of(text: &str, table: bool) -> Vec<u8> {
    let clean = crlf_to_lf(text);
    let mut out: Vec<u8> = Vec::with_capacity(text.len() + text.len() / 8);
    let mut heading = String::new();
    let mut cur: Vec<Block> = Vec::new();
    let mut size = 0usize;
    let whole;
    let all: Vec<Block> = if table {
        whole = Block { line: 1, text: Cow::Borrowed(js::trim(&clean)) };
        split_block(&whole, true)
    } else {
        blocks(&clean)
    };
    for b in &all {
        if !table && is_heading(&b.text) {
            write_chunk(&mut cur, &mut size, &heading, &mut out);
            heading = b.text.trim_start_matches('#').trim_start_matches(js_space).to_string();
            size = utf16_len(&b.text);
            cur.push(b.clone());
            continue;
        }
        let parts = if utf16_len(&b.text) > CHUNK_MAX { split_block(b, false) } else { vec![b.clone()] };
        for p in parts {
            let n = utf16_len(&p.text);
            if size + n > CHUNK_TARGET && !cur.is_empty() && !(cur.len() == 1 && is_heading(&cur[0].text)) {
                write_chunk(&mut cur, &mut size, &heading, &mut out);
            }
            cur.push(p);
            size += n + 2;
            if size > CHUNK_MAX {
                write_chunk(&mut cur, &mut size, &heading, &mut out);
            }
        }
    }
    write_chunk(&mut cur, &mut size, &heading, &mut out);
    out
}

pub fn chunk(args: &[String]) -> Result<Vec<u8>, String> {
    let text = into_text(input(args)?);
    let text = std::str::from_utf8(&text).map_err(|e| e.to_string())?;
    Ok(chunks_of(text, args.iter().any(|a| a == "--table")))
}

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).map(String::as_str)
}

/// Extract and chunk one source in a single pass, so its text never has to travel through Helm:
/// index-file --file P --kind K [--lang L] [--table] [--out F --header H]
/// Prints the chunks, one JSON object per line, then a last line {"done":true,"hasText":bool}.
pub fn index_file(args: &[String]) -> Result<Vec<u8>, String> {
    let path = arg(args, "--file").ok_or("--file needs a path")?;
    let kind = arg(args, "--kind").ok_or("--kind needs a kind")?;
    let text = match kind {
        "html" => page_text(std::fs::read(path).map_err(|e| e.to_string())?).1,
        "xlsx" => xlsx_text(path)?,
        "markdown" | "text" | "csv" | "web" | "note" => {
            let s = lossy_owned(std::fs::read(path).map_err(|e| e.to_string())?);
            match s.strip_prefix('\u{FEFF}') {
                Some(rest) => rest.to_string(),
                None => s,
            }
        }
        "code" => {
            let s = lossy_owned(std::fs::read(path).map_err(|e| e.to_string())?);
            format!("```{}\n{}\n```", arg(args, "--lang").unwrap_or(""), s)
        }
        other => return Err(format!("cannot index a {other}")),
    };
    if let (Some(out), false) = (arg(args, "--out"), text.is_empty()) {
        let mut file = std::fs::File::create(out).map_err(|e| e.to_string())?;
        use std::io::Write;
        file.write_all(arg(args, "--header").unwrap_or("").as_bytes()).and_then(|_| file.write_all(text.as_bytes())).and_then(|_| file.write_all(b"\n")).map_err(|e| e.to_string())?;
    }
    let mut out = if text.is_empty() { Vec::new() } else { chunks_of(&text, args.iter().any(|a| a == "--table")) };
    out.extend_from_slice(format!("{{\"done\":true,\"hasText\":{}}}\n", !text.is_empty()).as_bytes());
    Ok(out)
}

fn lossy_owned(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => lossy(e.as_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unclosed_tags_stay_linear() {
        let html = "<script ".repeat(2_000_000);
        let t = std::time::Instant::now();
        let (_, out) = page_text(html.into_bytes());
        assert!(out.len() <= 16_000_000);
        assert!(t.elapsed().as_secs() < 20);
    }

    #[test]
    fn splits_long_lines_by_utf16_units() {
        let line = "a".repeat(2500);
        let p = pieces(&line);
        assert_eq!(p.iter().map(|x| x.len()).collect::<Vec<_>>(), [1000, 1000, 500]);
    }
}
