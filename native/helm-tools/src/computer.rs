//! Helm's computer helper on Windows: the same JSON lines as src/main/computer/native/main.swift on the Mac.
//!
//!   {"id": 1, "cmd": "tree", ...}  ->  {"id": 1, "ok": true, "result": {...}, "ms": 12.3}
//!                                  or {"id": 1, "ok": false, "error": "plain words"}
//!
//! `abort` is handled at once by the reading thread; everything else runs one at a time, in order.
//! The Mac keeps its Swift helper. `--compact-fixture` and `--diff-fixture` work everywhere.

use crate::computer_tree;
use std::io::Read;

pub fn main(args: &[String]) -> i32 {
    if let Some(mode) = args.iter().find(|a| *a == "--compact-fixture" || *a == "--diff-fixture") {
        let mut input = String::new();
        if std::io::stdin().read_to_string(&mut input).is_err() {
            return 1;
        }
        return match computer_tree::run_fixture(mode, &input) {
            Ok(out) => {
                println!("{out}");
                0
            }
            Err(e) => {
                println!("{{\"error\":\"{e}\"}}");
                1
            }
        };
    }
    serve()
}

/// Follows one window for the notes Helm draws on it. The Mac asks the system itself (overlay/watch.ts).
#[cfg(windows)]
pub fn watch(args: &[String]) -> i32 {
    crate::computer_win::watch::main(args)
}

#[cfg(not(windows))]
pub fn watch(_: &[String]) -> i32 {
    serve()
}

#[cfg(windows)]
fn serve() -> i32 {
    crate::computer_win::serve()
}

#[cfg(not(windows))]
fn serve() -> i32 {
    eprintln!("The computer helper in helm-tools is for Windows. The Mac uses Helm Computer.app.");
    2
}
