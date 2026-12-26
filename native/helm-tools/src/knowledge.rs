//! helm-knowledge. Keep in step with src/main/knowledge/bin/lib.mjs (a test compares the two).

use crate::http::{self, Failure};
use crate::js;
use serde_json::{json, Map, Value};
use std::io::Read;
use std::time::Duration;

const HELP: &str = r#"helm-knowledge: search the knowledge bases attached to this chat, or save to one when the user asks.

  helm-knowledge search "refund policy"            (best passages, with each source's path)
  helm-knowledge search --base "Bakery" "flour"     (only one knowledge base)
  helm-knowledge read "Bakery/files/handbook.pdf"   (one whole source; --offset N reads on)
  helm-knowledge list                               (the bases and their sources)
  helm-knowledge add --base "Bakery" notes.pdf https://example.com/guide
                                                    (files, folders, web pages; paths absolute, ~ or relative to this chat's folder)
  helm-knowledge add --base "Bakery" --title "Hours" --note "We open at 6"   (--note - reads the text from stdin)
  --create on add makes the base; only when the user clearly wants a new one. Only save when the user asks in this chat.
"#;

fn parse(argv: &[String]) -> Result<Option<(&'static str, Map<String, Value>)>, String> {
    let Some(cmd) = argv.first().map(String::as_str).filter(|c| !c.is_empty() && !matches!(*c, "help" | "--help" | "-h")) else {
        return Ok(None);
    };
    let mut words: Vec<&str> = Vec::new();
    let (mut base, mut offset, mut limit, mut title, mut note): (Option<&str>, Option<&str>, Option<&str>, Option<&str>, Option<&str>) = (None, None, None, None, None);
    let mut create = false;
    let mut i = 1;
    while i < argv.len() {
        let a = argv[i].as_str();
        if a == "--create" {
            create = true;
        } else if matches!(a, "--base" | "--offset" | "--limit" | "--title" | "--note") {
            i += 1;
            let v = argv.get(i).map(String::as_str).ok_or_else(|| format!("{a} needs a value"))?;
            match a {
                "--base" => base = Some(v),
                "--offset" => offset = Some(v),
                "--title" => title = Some(v),
                "--note" => note = Some(v),
                _ => limit = Some(v),
            }
        } else {
            words.push(a);
        }
        i += 1;
    }
    let filled = |v: Option<&str>| v.filter(|s| !s.is_empty()).map(str::to_string);
    let text = words.join(" ");
    let text = js::trim(&text);
    let mut args = Map::new();
    match cmd {
        "search" | "find" => {
            if text.is_empty() {
                return Err("search needs words to look for: helm-knowledge search \"refund policy\"".into());
            }
            args.insert("query".into(), json!(text));
            if let Some(b) = filled(base) {
                args.insert("base".into(), json!(b));
            }
            if let Some(l) = filled(limit) {
                args.insert("limit".into(), js::number_value(js::number(&l)));
            }
            Ok(Some(("search", args)))
        }
        "read" | "open" => {
            if text.is_empty() {
                return Err("read needs a source path: helm-knowledge read \"Bakery/files/handbook.pdf\"".into());
            }
            args.insert("path".into(), json!(text));
            if let Some(o) = filled(offset) {
                args.insert("offset".into(), js::number_value(js::number(&o)));
            }
            Ok(Some(("read", args)))
        }
        "list" | "ls" => Ok(Some(("list", args))),
        "add" => {
            let Some(b) = filled(base) else {
                return Err("add needs --base: helm-knowledge add --base \"Bakery\" notes.pdf".into());
            };
            let is_url = |w: &str| {
                let l = w.to_ascii_lowercase();
                l.starts_with("http://") || l.starts_with("https://") || l.starts_with("www.")
            };
            args.insert("base".into(), json!(b));
            args.insert("paths".into(), json!(words.iter().copied().filter(|w| !is_url(w)).collect::<Vec<_>>()));
            args.insert("urls".into(), json!(words.iter().copied().filter(|w| is_url(w)).collect::<Vec<_>>()));
            if let Some(n) = note {
                args.insert("note".into(), json!(n));
            }
            if let Some(t) = filled(title) {
                args.insert("title".into(), json!(t));
            }
            if create {
                args.insert("create".into(), json!(true));
            }
            Ok(Some(("add", args)))
        }
        _ => Err(format!("Unknown command \"{cmd}\". Run: helm-knowledge help")),
    }
}

pub fn main(argv: &[String]) -> Result<Vec<u8>, String> {
    let Some((command, mut args)) = parse(argv)? else {
        return Ok(HELP.as_bytes().to_vec());
    };
    // `--note -`: the note's text comes from stdin (a heredoc).
    if command == "add" && args.get("note").and_then(Value::as_str) == Some("-") {
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text).map_err(|e| e.to_string())?;
        args.insert("note".into(), json!(text));
    }
    let get = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let (Some(url), Some(token), Some(chat)) = (get("HELM_KNOWLEDGE_URL"), get("HELM_KNOWLEDGE_TOKEN"), get("HELM_KNOWLEDGE_CHAT")) else {
        return Err("Knowledge bases are not available here (this is not a Tinihero chat with a knowledge base attached).".into());
    };
    let body = serde_json::to_vec(&json!({ "chat": chat, "command": command, "args": args })).map_err(|e| e.to_string())?;
    // The .mjs resolves /v1/command against the origin, so any path in the URL is dropped.
    let origin = match url.strip_prefix("http://") {
        Some(rest) => format!("http://{}", rest.split('/').next().unwrap_or(rest)),
        None => url.clone(),
    };
    let socket = get("HELM_KNOWLEDGE_SOCKET");
    let res = http::post_via(socket.as_deref(), &origin, "/v1/command", &token, &body, Duration::from_secs(if command == "add" { 600 } else { 60 })).map_err(|f| {
        if f == Failure::Timeout { "Tinihero took too long to answer.".to_string() } else { "Could not reach Tinihero. Is the Tinihero app still running?".to_string() }
    })?;
    let text = String::from_utf8_lossy(&res.body);
    let Ok(v) = serde_json::from_str::<Value>(&js::repair_surrogates(&text)) else {
        return Err(format!("Tinihero answered with something unexpected (HTTP {}).", res.status));
    };
    let truthy = match v.get("ok") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(_) => true,
    };
    if !truthy {
        return Err(v.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()).map(str::to_string).unwrap_or_else(|| format!("Tinihero said no (HTTP {}).", res.status)));
    }
    let mut out = v.get("result").and_then(|r| r.get("text")).and_then(Value::as_str).unwrap_or("undefined").to_string();
    out.push('\n');
    Ok(out.into_bytes())
}
