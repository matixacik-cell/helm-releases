//! helm-browser's everyday commands. Keep in step with src/main/browser/bin/lib.mjs (tests compare the two).
//! The launchers (bin/helm-browser, .cmd) send only the commands below here; the rest (batch, needs-you, tabs,
//! the dot ones and anything new) runs on the .mjs.

use crate::http::{self, Failure};
use crate::js;
use serde_json::{json, Map, Value};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const HELP: &str = r#"helm-browser: drive Tinihero's built-in browser (the panel the user sees).

  helm-browser navigate <url>                 open a page ("localhost:3000" works)
  helm-browser page-text [from]               the WHOLE page's text at once (read pages with this, never by scrolling)
  helm-browser snapshot [--json]              the start of the page text + clickable elements as refs [e1], [e2]...
  helm-browser click <ref|text>               click e.g. e3, or "Sign in"
  helm-browser type <ref|text> <text> [--submit]   replace a field's text, pick a drop-down's option by its words, or set a date (2031-05-04); --submit presses Enter
  helm-browser press <key>                    Enter, Tab, Escape, ArrowDown, Meta+A...
  helm-browser scroll <up|down|top|bottom|left|right|eN> [pixels] [--shot]   a whole screen (--shot: and a picture)
  helm-browser screenshot [--phone] [file]    save a picture, prints its path; only when the look matters (--phone: 390x844)
  helm-browser batch '<JSON steps>'           several steps in one go, e.g. '[{"tool":"type","args":{"element":"From","text":"Oslo"}},{"tool":"click","args":{"element":"Search"}}]'
  helm-browser back | forward | reload | status
  helm-browser console [limit]                recent console messages
  helm-browser network-errors [limit]         failed requests
  helm-browser wait-for <text> [--selector <css>] [--timeout <ms>]
  helm-browser tabs | open-tab <url> | switch-tab <id> | run-js <code>
                                              (only with "Control your Chrome": the user's own Chrome)
  helm-browser needs-you <what>               (a Hero's own computer) hand it to the user: a sign-in, password,
                                              2FA code, captcha or payment; waits until they press Done
  helm-browser dot-desktop <json>              see and use your Hero’s Linux desktop
  helm-browser dot-terminal <command>        run a Linux command in your Hero’s files
  helm-browser dot-note|dot-memory|dot-apps|dot-app|dot-approval|dot-setup '<JSON arguments>'
  helm-browser dot-message '{"to":"Harbor Research","text":"..."}'   another Hero answers in its own chat
  helm-browser dot-group '{"members":["Harbor Research"],"text":"..."}'   a group chat, everyone at once
  helm-browser dot-create '{"name":"Lead Finder","instructions":"...","folder":"Agency"}'   a new Hero, set up (only once your owner said its job; else ask first with dot-setup)
  helm-browser dot-update '{"dot":"Lead Finder","instructions":"..."}' | dot-group-create | dot-group-add | dot-group-remove

Output is JSON (snapshot prints readable text unless --json). Errors go to stderr, exit code 1.
"#;

struct Call {
    command: &'static str,
    args: Value,
    json: bool,
    screenshot: Option<String>,
}

fn is_ref(s: &str) -> bool {
    let digits = s.strip_prefix('e').unwrap_or("");
    (1..=6).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
}

fn target(s: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(if is_ref(s) { "ref" } else { "element" }.to_string(), json!(s));
    m
}

fn parse(argv: &[String]) -> Result<Option<Call>, String> {
    let (mut submit, mut as_json, mut help, mut phone, mut shot) = (false, false, false, false, false);
    let (mut selector, mut timeout): (Option<String>, Option<String>) = (None, None);
    let mut pos: Vec<String> = Vec::new();
    let mut i = 0;
    while i < argv.len() {
        let a = argv[i].as_str();
        match a {
            "--submit" => submit = true,
            "--json" => as_json = true,
            "--phone" => phone = true,
            "--shot" => shot = true,
            "--help" | "-h" => help = true,
            "--selector" | "--timeout" => {
                i += 1;
                let v = argv.get(i).ok_or_else(|| format!("{a} needs a value"))?.clone();
                if a == "--selector" {
                    selector = Some(v);
                } else {
                    timeout = Some(v);
                }
            }
            _ => pos.push(a.to_string()),
        }
        i += 1;
    }
    let cmd = if pos.is_empty() { String::new() } else { pos.remove(0).to_lowercase() };
    if cmd.is_empty() || cmd == "help" || help {
        return Ok(None);
    }
    let need = |pos: &[String], what: &str| if pos.is_empty() { Err(format!("{cmd}: missing {what}. Run \"helm-browser help\".")) } else { Ok(()) };
    let call = |command: &'static str, args: Value| Ok(Some(Call { command, args, json: as_json, screenshot: None }));
    match cmd.as_str() {
        "navigate" | "open" | "goto" => {
            need(&pos, "url")?;
            call("navigate", json!({ "url": pos.join(" ") }))
        }
        "snapshot" => call("snapshot", json!({})),
        "page-text" | "page_text" | "text" | "read" => {
            let from = pos.first().map(|s| js::number(s));
            if from.is_some_and(|n| !n.is_finite()) {
                return Err("page-text: from is a character number (from the \"More text follows\" line)".into());
            }
            call("page_text", from.filter(|n| *n != 0.0).map_or(json!({}), |n| json!({ "from": js::number_value(n) })))
        }
        "click" => {
            need(&pos, "element (ref like e3, or its text)")?;
            call("click", Value::Object(target(&pos.join(" "))))
        }
        "type" | "fill" => {
            need(&pos, "element and text")?;
            let first = pos.remove(0);
            if pos.is_empty() {
                return Err("type: missing text (use \"\" to clear the field)".into());
            }
            let mut args = target(&first);
            args.insert("text".into(), json!(pos.join(" ")));
            args.insert("submit".into(), json!(submit));
            call("type", Value::Object(args))
        }
        "press" => {
            need(&pos, "key")?;
            call("press", json!({ "key": pos.concat() }))
        }
        "scroll" => {
            need(&pos, "direction or ref")?;
            let amount = pos.get(1).map(|s| js::number(s));
            if amount.is_some_and(|n| !n.is_finite()) {
                return Err("scroll: amount must be a number of pixels".into());
            }
            let mut args = Map::new();
            if is_ref(&pos[0]) {
                args.insert("ref".into(), json!(pos[0]));
            } else {
                args.insert("direction".into(), json!(pos[0]));
                if let Some(n) = amount {
                    args.insert("amount".into(), js::number_value(n));
                }
            }
            if shot {
                args.insert("screenshot".into(), json!(true));
            }
            call("scroll", Value::Object(args))
        }
        "screenshot" => {
            let shot = pos.first().filter(|p| !p.is_empty()).cloned();
            Ok(Some(Call { command: "screenshot", args: if phone { json!({ "phone": true }) } else { json!({}) }, json: as_json, screenshot: shot }))
        }
        "console" | "network-errors" | "network_errors" => {
            let limit = pos.first().map(|s| js::number(s));
            if limit.is_some_and(|n| !n.is_finite()) {
                return Err(format!("{cmd}: limit must be a number"));
            }
            let name = if cmd == "console" { "console" } else { "network_errors" };
            call(name, limit.map_or(json!({}), |n| json!({ "limit": js::number_value(n) })))
        }
        "wait-for" | "wait_for" => {
            let selector = selector.filter(|s| !s.is_empty());
            if pos.is_empty() && selector.is_none() {
                return Err("wait-for: give text to wait for, or --selector <css>".into());
            }
            let mut args = Map::new();
            if !pos.is_empty() {
                args.insert("text".into(), json!(pos.join(" ")));
            }
            if let Some(s) = selector {
                args.insert("selector".into(), json!(s));
            }
            if let Some(t) = timeout {
                args.insert("timeout_ms".into(), js::number_value(js::number(&t)));
            }
            call("wait_for", Value::Object(args))
        }
        "back" => call("back", json!({})),
        "forward" => call("forward", json!({})),
        "reload" => call("reload", json!({})),
        "status" => call("status", json!({})),
        _ => Err(format!("Unknown command \"{cmd}\". Run \"helm-browser help\".")),
    }
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn call_browser(url: &str, token: &str, chat: Option<&str>, command: &str, args: Value) -> Result<Value, String> {
    let mut body = Map::new();
    if let Some(c) = chat {
        body.insert("chat".into(), json!(c));
    }
    body.insert("command".into(), json!(command));
    body.insert("args".into(), args);
    let body = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
    let socket = env("HELM_BROWSER_SOCKET");
    let res = http::post_via(socket.as_deref(), url, "/v1/command", token, &body, Duration::from_secs(90)).map_err(|f| {
        let why = if f == Failure::Timeout { "The operation was aborted due to timeout" } else { "fetch failed" };
        format!("Could not reach Tinihero's browser ({why}). Is Tinihero still open?")
    })?;
    let text = String::from_utf8_lossy(&res.body);
    let parsed: Option<Value> = serde_json::from_str(&js::repair_surrogates(&text)).ok();
    match parsed {
        Some(mut v) if (200..300).contains(&res.status) && v.get("ok") == Some(&json!(true)) => Ok(v.get_mut("result").map(Value::take).unwrap_or(Value::Null)),
        other => Err(other.as_ref().and_then(|v| v.get("error")).and_then(Value::as_str).filter(|e| !e.is_empty()).map(str::to_string).unwrap_or_else(|| format!("Tinihero's browser answered HTTP {}", res.status))),
    }
}

/// path.resolve: absolute, with . and .. worked out.
fn resolve(path: &Path) -> PathBuf {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut out = PathBuf::new();
    for part in absolute.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

fn line(mut text: String) -> Vec<u8> {
    text.push('\n');
    text.into_bytes()
}

/// A picture in a result goes to a file: Helm's panel answers a PNG, the user's Chrome and the dots computer a
/// small JPEG. Gives the path and takes the image data out of the result. None = no picture in it.
fn save_picture(result: &mut Value, path: Option<&str>) -> Result<Option<String>, String> {
    let Some(map) = result.as_object_mut() else { return Ok(None) };
    let (small, png, mime) = (map.shift_remove("imageBase64"), map.shift_remove("pngBase64"), map.shift_remove("mimeType"));
    let Some(data) = small.or(png).and_then(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_string)) else {
        return Ok(None);
    };
    let file = match path {
        Some(p) => resolve(Path::new(p)),
        None => {
            let ext = if mime == Some(json!("image/jpeg")) { "jpg" } else { "png" };
            let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
            resolve(&std::env::temp_dir().join("helm-browser").join(format!("shot-{ms}.{ext}")))
        }
    };
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&file, js::base64(&data)).map_err(|e| e.to_string())?;
    Ok(Some(file.to_string_lossy().into_owned()))
}

/// lib.mjs formatPageText, with the command's wording for the next part.
fn page_text(p: &Value) -> String {
    let text = |key: &str, none: &str| p.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(none).to_string();
    let url = p.get("url").map_or("undefined", |v| v.as_str().unwrap_or(""));
    let num = |key: &str| p.get(key).map_or_else(|| "undefined".to_string(), js::stringify);
    let next = p.get("next").filter(|v| !v.is_null());
    let part = if next.is_some() || p.get("from").and_then(Value::as_f64).is_some_and(|n| n > 0.0) {
        format!(" (characters {}-{} of {})", num("from"), num("to"), num("total"))
    } else {
        String::new()
    };
    let more = next.map_or(String::new(), |n| format!("\n\nMore text follows: helm-browser page-text {}", js::stringify(n)));
    format!("Page: {}\nURL: {url}\n\nPage text{part}:\n{}{more}", text("title", "(no title)"), text("text", "(no text)"))
}

pub fn main(argv: &[String]) -> Result<Vec<u8>, String> {
    let Some(call) = parse(argv)? else {
        return Ok(HELP.as_bytes().to_vec());
    };
    let (Some(url), Some(token)) = (env("HELM_BROWSER_URL"), env("HELM_BROWSER_TOKEN")) else {
        return Err("Tinihero's browser is not available here (HELM_BROWSER_URL / HELM_BROWSER_TOKEN are not set). It only works inside a Tinihero chat.".into());
    };
    let chat = env("HELM_BROWSER_CHAT");
    let mut result = call_browser(url.trim_end_matches('/'), &token, chat.as_deref(), call.command, call.args)?;
    if call.command == "snapshot" && !call.json {
        return Ok(line(result.get("formatted").and_then(Value::as_str).unwrap_or("undefined").to_string()));
    }
    if call.command == "page_text" && !call.json {
        return Ok(line(page_text(&result)));
    }
    if call.command == "screenshot" {
        let path = save_picture(&mut result, call.screenshot.as_deref())?;
        let mut out = Map::new();
        if let Some(p) = path {
            out.insert("path".into(), json!(p));
        }
        for key in ["width", "height", "url"] {
            if let Some(v) = result.get(key) {
                out.insert(key.into(), v.clone());
            }
        }
        if result.get("phone").and_then(Value::as_bool) == Some(true) {
            out.insert("phone".into(), json!(true));
        }
        return Ok(line(js::stringify(&Value::Object(out))));
    }
    if call.command == "scroll" {
        if let Some(path) = save_picture(&mut result, None)? {
            if let Some(map) = result.as_object_mut() {
                map.shift_insert(0, "path".into(), json!(path));
            }
        }
    }
    if call.command == "snapshot" {
        if let Some(map) = result.as_object_mut() {
            map.shift_remove("formatted");
        }
    }
    Ok(line(js::stringify(&result)))
}
