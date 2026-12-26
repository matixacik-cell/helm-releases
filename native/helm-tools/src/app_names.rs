//! Windows' `open_app` by the name people use: the Start menu's. "Open Roblox" or "open Discord" names a shortcut
//! ("Roblox Player.lnk", "Discord.lnk"), not a program on PATH, so `ShellExecuteW("Roblox")` alone fails.
//! Plain file walking and matching (no Win32), so it is unit-tested on any machine; computer_win.rs uses it.

use std::path::{Path, PathBuf};

/// Built-in Windows apps people name that have no shortcut file (Store apps) or a different program name.
pub fn alias(name: &str) -> Option<&'static str> {
    let n = norm(name);
    Some(match n.as_str() {
        "calculator" => "calc",
        "settings" | "windows settings" => "ms-settings:",
        "file explorer" | "explorer" | "files" => "explorer",
        "command prompt" | "cmd" => "cmd",
        "paint" | "ms paint" => "mspaint",
        "microsoft store" | "store" => "ms-windows-store:",
        "task manager" => "taskmgr",
        "control panel" => "control",
        "powershell" | "windows powershell" => "powershell",
        "notepad" => "notepad",
        _ => return None,
    })
}

/// Lower case, no ".lnk"-style ending, single spaces.
fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn stem(p: &Path) -> String {
    norm(&p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default())
}

const SHORTCUTS: [&str; 3] = ["lnk", "url", "appref-ms"];

/// The shortcut that best fits `query`: the same name, else one that starts with it ("Roblox" -> "Roblox Player"),
/// else one containing all its words. Never an uninstaller, help file or website link of the same app.
pub fn pick_shortcut(query: &str, candidates: &[PathBuf]) -> Option<PathBuf> {
    let q = norm(query);
    if q.is_empty() {
        return None;
    }
    let usable: Vec<(&PathBuf, String)> = candidates
        .iter()
        .map(|p| (p, stem(p)))
        .filter(|(_, s)| !["uninstall", "remove ", "readme", "help", "website", "manual", "release notes"].iter().any(|w| s.contains(w)))
        .collect();
    let words: Vec<&str> = q.split(' ').collect();
    let pick = |f: &dyn Fn(&str) -> bool| {
        let mut hits: Vec<&(&PathBuf, String)> = usable.iter().filter(|(_, s)| f(s)).collect();
        // The app itself before its maker's tools ("Roblox" = Roblox Player, not Roblox Studio), then the shortest name.
        let tool = |s: &str| s.split(' ').any(|w| ["studio", "editor", "beta", "tools", "sdk", "server", "dev"].contains(&w));
        hits.sort_by_key(|(p, s)| (tool(s), s.len(), p.components().count()));
        hits.first().map(|(p, _)| (*p).clone())
    };
    pick(&|s| s == q).or_else(|| pick(&|s| s.starts_with(&format!("{q} ")))).or_else(|| pick(&|s| words.iter().all(|w| s.split(' ').any(|x| x.starts_with(w)))))
}

/// Every shortcut under these folders (a few levels deep: the Start menu keeps apps in folders).
pub fn shortcuts_in(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for root in roots {
        walk(root, 0, &mut out);
    }
    out
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 || out.len() > 5000 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() {
            walk(&p, depth + 1, out);
        } else if p.extension().is_some_and(|x| SHORTCUTS.iter().any(|s| x.eq_ignore_ascii_case(s))) {
            out.push(p);
        }
    }
}

/// The Start menu (all users + this user) and both desktops, from the environment Windows gives every program.
pub fn start_menu_roots(env: impl Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let programs = ["Microsoft", "Windows", "Start Menu", "Programs"];
    let mut roots = Vec::new();
    for var in ["ProgramData", "APPDATA"] {
        if let Some(base) = env(var) {
            roots.push(programs.iter().fold(PathBuf::from(base), |p, s| p.join(s)));
        }
    }
    for var in ["USERPROFILE", "PUBLIC"] {
        if let Some(base) = env(var) {
            roots.push(PathBuf::from(base).join("Desktop"));
        }
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn same_name_then_starts_with_then_all_words() {
        let c = paths(&[
            "C:/PD/Start Menu/Programs/Roblox/Roblox Studio.lnk",
            "C:/PD/Start Menu/Programs/Roblox/Roblox Player.lnk",
            "C:/AD/Start Menu/Programs/Discord Inc/Discord.lnk",
            "C:/AD/Start Menu/Programs/Discord Inc/Uninstall Discord.lnk",
            "C:/Users/a/Desktop/Minecraft Launcher.lnk",
            "C:/PD/Start Menu/Programs/Google Chrome.lnk",
            "C:/Users/a/Desktop/Fortnite.url",
        ]);
        assert_eq!(pick_shortcut("Discord", &c).unwrap(), PathBuf::from("C:/AD/Start Menu/Programs/Discord Inc/Discord.lnk"));
        assert_eq!(pick_shortcut("roblox", &c).unwrap(), PathBuf::from("C:/PD/Start Menu/Programs/Roblox/Roblox Player.lnk"));
        assert_eq!(pick_shortcut("Roblox Studio", &c).unwrap(), PathBuf::from("C:/PD/Start Menu/Programs/Roblox/Roblox Studio.lnk"));
        assert_eq!(pick_shortcut("minecraft", &c).unwrap(), PathBuf::from("C:/Users/a/Desktop/Minecraft Launcher.lnk"));
        assert_eq!(pick_shortcut("chrome", &c).unwrap(), PathBuf::from("C:/PD/Start Menu/Programs/Google Chrome.lnk"));
        assert_eq!(pick_shortcut("  FORTNITE ", &c).unwrap(), PathBuf::from("C:/Users/a/Desktop/Fortnite.url"));
        assert!(pick_shortcut("Photoshop", &c).is_none());
        assert!(pick_shortcut("", &c).is_none());
    }

    #[test]
    fn never_the_uninstaller() {
        let c = paths(&["C:/x/Uninstall Zoom.lnk", "C:/x/Zoom Website.url"]);
        assert!(pick_shortcut("zoom", &c).is_none());
    }

    #[test]
    fn built_in_apps_by_their_everyday_names() {
        assert_eq!(alias("Calculator"), Some("calc"));
        assert_eq!(alias("settings"), Some("ms-settings:"));
        assert_eq!(alias("File  Explorer"), Some("explorer"));
        assert_eq!(alias("Roblox"), None);
    }

    #[test]
    fn finds_shortcuts_in_folders_and_skips_other_files() {
        let dir = std::env::temp_dir().join(format!("helm-app-names-{}", std::process::id()));
        let games = dir.join("Programs").join("Games");
        std::fs::create_dir_all(&games).unwrap();
        std::fs::write(games.join("Roblox Player.lnk"), b"").unwrap();
        std::fs::write(games.join("notes.txt"), b"").unwrap();
        std::fs::write(dir.join("Steam Game.URL"), b"").unwrap();
        let mut found: Vec<String> = shortcuts_in(&[dir.clone(), dir.join("missing")]).iter().map(|p| stem(p)).collect();
        found.sort();
        assert_eq!(found, vec!["roblox player", "steam game"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_roots_windows_names() {
        let env = |k: &str| match k {
            "ProgramData" => Some("C:\\ProgramData".to_string()),
            "APPDATA" => Some("C:\\Users\\a\\AppData\\Roaming".to_string()),
            "USERPROFILE" => Some("C:\\Users\\a".to_string()),
            _ => None,
        };
        let roots = start_menu_roots(env);
        assert_eq!(roots.len(), 3);
        assert!(roots[0].ends_with("Programs"));
        assert!(roots[2].ends_with("Desktop"));
    }
}
