//! The process table and stopping a process tree, for Helm's task monitor.
//!
//! One long-lived process: Helm writes a JSON line to stdin and reads one back.
//!   {"id":1,"op":"table"}                      -> {"id":1,"rows":[{"pid":..,"ppid":..,"command":"..","startedAt":ms}]}
//!   {"id":2,"op":"kill_tree","root":R,"pid":P} -> {"id":2,"killed":true}
//! When Helm goes away stdin closes and this ends, so it cannot be left behind.

use serde_json::{json, Value};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
#[cfg(not(windows))]
use sysinfo::Signal;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};

fn refresh(sys: &mut System) {
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
}

/// The argument quoting Windows programs expect, so a command reads as its original command line did.
#[cfg(windows)]
fn quote(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut slashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => slashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(slashes));
                slashes = 0;
                out.push(c);
            }
        }
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}

fn command_line(p: &sysinfo::Process) -> String {
    let parts: Vec<String> = p.cmd().iter().map(|a| a.to_string_lossy().into_owned()).collect();
    if parts.is_empty() {
        return p.name().to_string_lossy().into_owned();
    }
    #[cfg(windows)]
    return parts.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ");
    #[cfg(not(windows))]
    parts.join(" ")
}

fn table(sys: &mut System) -> Value {
    refresh(sys);
    let mut rows: Vec<_> = sys.processes().values().collect();
    rows.sort_by_key(|p| p.pid().as_u32());
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|p| {
            let mut row = json!({ "pid": p.pid().as_u32(), "ppid": p.parent().map_or(0, Pid::as_u32), "command": command_line(p) });
            if p.start_time() > 0 {
                row["startedAt"] = json!(p.start_time() * 1000);
            }
            row
        })
        .collect();
    json!({ "rows": rows })
}

/// `pid` and everything under it, children first. A "child" that started before its parent is not one:
/// Windows keeps a dead parent's id on its children, and that id can be reused by something unrelated.
fn subtree(sys: &System, pid: Pid) -> Vec<Pid> {
    let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
    for p in sys.processes().values() {
        if let Some(parent) = p.parent() {
            children.entry(parent).or_default().push(p.pid());
        }
    }
    fn walk(sys: &System, children: &HashMap<Pid, Vec<Pid>>, pid: Pid, depth: usize, seen: &mut HashSet<Pid>, out: &mut Vec<Pid>) {
        if depth > 20 || !seen.insert(pid) {
            return;
        }
        let started = sys.process(pid).map_or(0, |p| p.start_time());
        for &child in children.get(&pid).map_or(&[][..], Vec::as_slice) {
            if child != pid && sys.process(child).is_some_and(|c| c.start_time() >= started) {
                walk(sys, children, child, depth + 1, seen, out);
            }
        }
        out.push(pid);
    }
    let mut out = Vec::new();
    walk(sys, &children, pid, 0, &mut HashSet::new(), &mut out);
    out
}

/// Ends `pid` and what it started, only if it is still a direct child of `root`.
fn kill_tree(sys: &mut System, root: u32, pid: u32) -> Value {
    refresh(sys);
    let target = Pid::from_u32(pid);
    let under_root = sys.process(target).is_some_and(|p| p.parent() == Some(Pid::from_u32(root)));
    if !under_root || pid <= 4 || pid == std::process::id() {
        return json!({ "killed": false });
    }
    let pids = subtree(sys, target);
    stop(sys, &pids);
    json!({ "killed": true })
}

/// Windows has no polite stop for a console process: like taskkill /T /F.
#[cfg(windows)]
fn stop(sys: &System, pids: &[Pid]) {
    for pid in pids {
        if let Some(p) = sys.process(*pid) {
            p.kill();
        }
    }
}

/// SIGTERM, then two seconds later SIGKILL for whatever is left of the same processes.
#[cfg(not(windows))]
fn stop(sys: &System, pids: &[Pid]) {
    let started: Vec<(Pid, u64)> = pids.iter().filter_map(|pid| sys.process(*pid).map(|p| (*pid, p.start_time()))).collect();
    for (pid, _) in &started {
        if let Some(p) = sys.process(*pid) {
            p.kill_with(Signal::Term);
        }
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let mut later = System::new();
        refresh(&mut later);
        for (pid, start) in started {
            if let Some(p) = later.process(pid).filter(|p| p.start_time() == start) {
                p.kill_with(Signal::Kill);
            }
        }
    });
}

fn answer(sys: &mut System, request: &Value) -> Value {
    let number = |key: &str| request.get(key).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());
    let mut reply = match (request.get("op").and_then(Value::as_str), number("root"), number("pid")) {
        (Some("table"), _, _) => table(sys),
        (Some("kill_tree"), Some(root), Some(pid)) => kill_tree(sys, root, pid),
        _ => json!({ "error": "bad request" }),
    };
    reply["id"] = request.get("id").cloned().unwrap_or(Value::Null);
    reply
}

pub fn serve() -> i32 {
    let mut sys = System::new();
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(request) => answer(&mut sys, &request),
            Err(_) => json!({ "id": Value::Null, "error": "bad json" }),
        };
        if writeln!(stdout, "{reply}").and_then(|_| stdout.flush()).is_err() {
            break;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_with_the_request_id() {
        let mut sys = System::new();
        let reply = answer(&mut sys, &json!({ "id": 7, "op": "table" }));
        assert_eq!(reply["id"], json!(7));
        let me = std::process::id();
        let rows = reply["rows"].as_array().unwrap();
        let row = rows.iter().find(|r| r["pid"] == json!(me)).expect("this process is listed");
        assert!(row["ppid"].as_u64().unwrap() > 0);
        assert!(row["command"].as_str().unwrap().contains("helm_tools") || row["command"].as_str().unwrap().contains("helm-tools"));
        assert!(row["startedAt"].as_u64().unwrap() > 1_600_000_000_000);
    }

    #[test]
    fn refuses_what_is_not_under_the_root() {
        let mut sys = System::new();
        let me = std::process::id();
        assert_eq!(kill_tree(&mut sys, 1, me)["killed"], json!(false));
        assert_eq!(kill_tree(&mut sys, me, 4_000_000)["killed"], json!(false));
        assert_eq!(answer(&mut sys, &json!({ "id": 1, "op": "kill_tree" }))["error"], json!("bad request"));
    }

    #[cfg(windows)]
    #[test]
    fn quotes_like_windows() {
        assert_eq!(quote("plain"), "plain");
        assert_eq!(quote("a b"), "\"a b\"");
        assert_eq!(quote(""), "\"\"");
        assert_eq!(quote("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(quote("C:\\dir with space\\"), "\"C:\\dir with space\\\\\"");
    }
}
