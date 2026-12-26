//! Claude's PreToolUse hook: same behaviour as src/main/shell-guard/bin/helm-guard-hook.mjs,
//! plus `--judge`: the guard's rules run right here, and Electron only hears about a command
//! that needs the user's answer. Every failure still ends in exit 2.

use crate::guard;
use crate::http;
use serde_json::Value;
use std::io::{Read, Write};
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(3600);

fn ask(url: &str, socket: Option<&str>, body: &[u8]) -> Option<Vec<u8>> {
    let res = http::post_via(socket, url, "", "", body, WAIT).ok()?;
    if !(200..300).contains(&res.status) {
        return None;
    }
    serde_json::from_slice::<Value>(&res.body).ok().filter(Value::is_object)?;
    Some(res.body)
}

fn answer(args: &[String]) -> Option<Vec<u8>> {
    let url = args.first()?;
    let mut body = Vec::new();
    std::io::stdin().read_to_end(&mut body).ok()?;
    let socket = args.iter().position(|a| a == "--socket").and_then(|i| args.get(i + 1)).map(String::as_str);
    let judged = args.iter().position(|a| a == "--judge").and_then(|i| args.get(i + 1)).and_then(|b64| guard::parse_hook_context(b64)).and_then(|ctx| guard::judge_hook(&body, &ctx));
    match judged {
        Some(verdict) => Some(guard::hook_answer(&verdict)),
        None => ask(url, socket, &body),
    }
}

/// Exit 2 blocks the tool call, and that is what every failure here does.
pub fn main(args: &[String]) -> i32 {
    match answer(args) {
        Some(out) if std::io::stdout().write_all(&out).is_ok() => 0,
        _ => {
            eprintln!("Blocked: Tinihero could not check this.");
            2
        }
    }
}
