//! helm-sites. Keep in step with src/main/sites/bin/lib.mjs (a test compares the two).

use crate::http::{self, Failure};
use crate::js;
use serde_json::{json, Map, Value};
use std::time::Duration;

const HELP: &str = r#"helm-sites: run website dev servers through Tinihero (the user sees them on the Sites page).

  helm-sites start [folder] [--phone]   start the site here (or in folder); prints its URL
  helm-sites stop [folder] | --all      stop it (or every site Tinihero runs)
  helm-sites status [folder]            running? which URL?
  helm-sites logs [folder] [lines]      last lines of the dev server output
  helm-sites list                       sites in this folder + every running one

Output is JSON. Errors go to stderr, exit code 1.
"#;

fn parse(argv: &[String]) -> Result<Option<(&'static str, Map<String, Value>)>, String> {
    let mut pos: Vec<String> = Vec::new();
    let mut flags: Vec<&str> = Vec::new();
    for a in argv {
        if a.starts_with("--") || a == "-h" {
            flags.push(a);
        } else {
            pos.push(a.clone());
        }
    }
    let has = |f: &str| flags.contains(&f);
    let cmd = if pos.is_empty() { String::new() } else { pos.remove(0).to_lowercase() };
    if cmd.is_empty() || cmd == "help" || has("--help") || has("-h") {
        return Ok(None);
    }
    let mut args = Map::new();
    let path = |args: &mut Map<String, Value>, pos: &[String]| {
        if pos.first().is_some_and(|p| !p.is_empty()) {
            args.insert("path".into(), json!(pos.join(" ")));
        }
    };
    let command = match cmd.as_str() {
        "start" | "run" => {
            path(&mut args, &pos);
            if has("--phone") {
                args.insert("phone".into(), json!(true));
            }
            "start"
        }
        "stop" => {
            if has("--all") {
                args.insert("all".into(), json!(true));
            } else {
                path(&mut args, &pos);
            }
            "stop"
        }
        "status" | "url" => {
            path(&mut args, &pos);
            "status"
        }
        "logs" | "log" => {
            if pos.last().is_some_and(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_digit())) {
                let last = pos.pop().unwrap_or_default();
                args.insert("lines".into(), js::number_value(js::number(&last)));
            }
            path(&mut args, &pos);
            "logs"
        }
        "list" | "ls" => "list",
        _ => return Err(format!("Unknown command \"{cmd}\". Run \"helm-sites help\".")),
    };
    Ok(Some((command, args)))
}

pub fn main(argv: &[String]) -> Result<Vec<u8>, String> {
    let Some((command, args)) = parse(argv)? else {
        return Ok(HELP.as_bytes().to_vec());
    };
    let url = std::env::var("HELM_SITES_URL").ok().filter(|v| !v.is_empty());
    let token = std::env::var("HELM_SITES_TOKEN").ok().filter(|v| !v.is_empty());
    let (Some(url), Some(token)) = (url, token) else {
        return Err("Tinihero's sites tools are not available here (HELM_SITES_URL / HELM_SITES_TOKEN are not set). They only work inside a Tinihero chat.".into());
    };
    let cwd = std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let body = serde_json::to_vec(&json!({ "command": command, "args": args, "cwd": cwd })).map_err(|e| e.to_string())?;
    let socket = std::env::var("HELM_SITES_SOCKET").ok();
    let res = http::post_via(socket.as_deref(), url.trim_end_matches('/'), "/v1/command", &token, &body, Duration::from_secs(20 * 60)).map_err(|f| {
        let why = if f == Failure::Timeout { "The operation was aborted due to timeout" } else { "fetch failed" };
        format!("Could not reach Tinihero ({why}). Is Tinihero still open?")
    })?;
    let text = String::from_utf8_lossy(&res.body);
    let parsed: Option<Value> = serde_json::from_str(&js::repair_surrogates(&text)).ok();
    match parsed {
        Some(v) if (200..300).contains(&res.status) && v.get("ok") == Some(&json!(true)) => {
            let mut out = js::stringify(v.get("result").unwrap_or(&Value::Null));
            out.push('\n');
            Ok(out.into_bytes())
        }
        other => Err(other.as_ref().and_then(|v| v.get("error")).and_then(Value::as_str).filter(|e| !e.is_empty()).map(str::to_string).unwrap_or_else(|| format!("Tinihero answered HTTP {}", res.status))),
    }
}
