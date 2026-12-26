//! Helm's native tools: one binary, chosen by subcommand or by the name it is run as.
//!
//!   helm-tools version          proves the binary can run on this computer (Helm asks once at startup)
//!   helm-tools browser ...      same behaviour as src/main/browser/bin/helm-browser.mjs
//!   helm-tools sites ...        same behaviour as src/main/sites/bin/helm-sites.mjs
//!   helm-tools knowledge ...    same behaviour as src/main/knowledge/bin/helm-knowledge.mjs
//!   helm-tools procs-server     process table and tree stop, JSON lines on stdin/stdout
//!   helm-tools guard-hook URL   Claude's PreToolUse hook; exit 2 unless Helm's guard answers
//!   helm-tools seal wrap | unwrap   Windows: the key of the saved logins (seal.rs)
//!   helm-tools html-md | html-web | xlsx | chunk                  text extraction
//!   helm-tools probe-files | walk-files                                      file work off the main thread
//!   helm-tools git-write-tree | git-snapshot                             a turn's save point, without git add

#[cfg(any(windows, test))]
mod app_names;
mod browser;
mod computer;
#[cfg(any(windows, test))]
mod computer_find;
#[cfg(any(windows, test))]
mod computer_paper;
#[cfg(any(windows, test))]
mod computer_pixels;
#[cfg(any(windows, test))]
mod computer_text;
mod computer_tree;
mod computer_whole;
#[cfg(windows)]
mod computer_win;
mod files;
mod gitobj;
mod gitsnap;
mod guard;
mod hook;
mod http;
mod js;
mod knowledge;
mod procs;
#[cfg(windows)]
mod seal;
mod sites;
mod text;
#[cfg(any(windows, test))]
mod win_rules;

use std::io::Write;
use std::path::Path;

type Tool = fn(&[String]) -> Result<Vec<u8>, String>;

fn run(tool: Tool, args: &[String]) -> i32 {
    match tool(args) {
        Ok(out) => {
            // A closed pipe is the reader's choice, not an error of ours.
            let _ = std::io::stdout().lock().write_all(&out);
            0
        }
        Err(message) => {
            let _ = writeln!(std::io::stderr(), "Error: {}", message);
            1
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    let stem = args.first().and_then(|a| Path::new(a).file_stem()).map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    let (name, rest): (&str, &[String]) = if stem.starts_with("helm-") && stem != "helm-tools" {
        (&stem["helm-".len()..], args.get(1..).unwrap_or(&[]))
    } else {
        (args.get(1).map(String::as_str).unwrap_or(""), args.get(2..).unwrap_or(&[]))
    };
    let code = match name {
        "version" => {
            println!("helm-tools {}", env!("CARGO_PKG_VERSION"));
            0
        }
        "browser" => run(browser::main, rest),
        "sites" => run(sites::main, rest),
        "knowledge" => run(knowledge::main, rest),
        "procs-server" => procs::serve(),
        "guard-hook" => hook::main(rest),
        "guard-eval" => run(guard::eval_server, rest),
        "computer" => computer::main(rest),
        #[cfg(windows)]
        "seal" => seal::main(rest),
        "computer-watch" => computer::watch(rest),
        "html-md" => run(text::html_md, rest),
        "html-web" => run(text::html_web, rest),
        "xlsx" => run(text::xlsx, rest),
        "chunk" => run(text::chunk, rest),
        "index-file" => run(text::index_file, rest),
        "probe-files" => run(files::probe_files, rest),
        "walk-files" => run(files::walk_files, rest),
        "git-write-tree" => run(gitobj::write_tree, rest),
        "git-snapshot" => run(gitsnap::snapshot, rest),
        _ => {
            eprintln!("usage: helm-tools <browser|sites|knowledge|procs-server> [arguments]");
            2
        }
    };
    std::process::exit(code);
}
