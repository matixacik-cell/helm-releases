//! What the Windows computer helper decides from facts alone: whose window it is, which app a name means, whether a
//! document is a web page, and which words a step names. No Win32 here, so it is unit-tested on any machine;
//! computer_win.rs collects the facts and acts.

/// Every Store app's window belongs to one Windows program (ApplicationFrameHost). The app itself runs in its own
/// process and draws inside that frame, so that process is the window's owner. `inside`: the process drawing in the
/// frame now; `remembered`: the one seen there before (a minimised app leaves its frame); `same_title`: an app window
/// outside any frame with this frame's title. The host itself only when nothing else is known.
pub fn frame_owner(host: u32, inside: Option<u32>, remembered: Option<u32>, same_title: Option<u32>) -> u32 {
    [inside, remembered, same_title].into_iter().flatten().find(|p| *p != 0 && *p != host).unwrap_or(host)
}

/// A program that shows many apps under one name: the window's title is the app, and the program's name says nothing.
pub fn is_shared_host(stem: &str) -> bool {
    stem.eq_ignore_ascii_case("wwahost")
}

pub struct OpenApp {
    pub pid: u32,
    pub name: String,
    pub bundle_id: String,
    pub titles: Vec<String>,
}

/// The open app a name means: its program, its name, the start of its name, then a window's title.
pub fn pick_app(query: &str, front: u32, apps: &[OpenApp]) -> Option<usize> {
    let q = query.trim().to_lowercase();
    if q.is_empty() || q == "frontmost" {
        return apps.iter().position(|a| a.pid == front);
    }
    if let Ok(pid) = q.parse::<u32>() {
        return apps.iter().position(|a| a.pid == pid);
    }
    let by = |f: &dyn Fn(&OpenApp) -> bool| apps.iter().position(f);
    by(&|a| a.bundle_id == q).or_else(|| by(&|a| a.name.to_lowercase() == q)).or_else(|| by(&|a| a.name.to_lowercase().starts_with(&q))).or_else(|| by(&|a| a.titles.iter().any(|t| t.to_lowercase().contains(&q))))
}

/// Windows calls a web page a "document", the same as Notepad's text. The browser engine that made it tells them apart.
pub fn is_web_page(framework: &str) -> bool {
    matches!(framework.to_lowercase().as_str(), "chrome" | "gecko" | "webkit" | "internetexplorer" | "microsoftedge")
}

/// Where a field that would be filled really is (the Mac's forms.swift LoginPlace).
#[derive(Debug, Clone, PartialEq)]
pub struct LoginPlace {
    pub web: bool,
    /// The page's address without sign-in, query and fragment.
    pub address: Option<String>,
    /// The app's program, like "canvas.exe". None when several apps share it.
    pub program: Option<String>,
    pub password: bool,
}

impl LoginPlace {
    /// May this saved password go here? `expect` is `{host}` for a site or `{bundle}` for an app, exactly one of them.
    pub fn takes_password(&self, expect: &serde_json::Value) -> bool {
        let Some(e) = expect.as_object().filter(|e| e.len() == 1 && self.password) else { return false };
        if !self.web {
            return self.program.is_some() && self.program.as_deref() == e.get("bundle").and_then(|b| b.as_str());
        }
        let Some(host) = e.get("host").and_then(|h| h.as_str()).map(str::to_lowercase).filter(|h| !h.is_empty()) else { return false };
        let Some(at) = self.address.as_deref().and_then(|a| url::Url::parse(a).ok()) else { return false };
        let there = at.host_str().unwrap_or("").to_lowercase();
        at.scheme() == "https" && at.port().is_none() && (there == host || there.ends_with(&format!(".{host}")))
    }

    /// May a username or a personal detail go here? The very page, or the app, that Helm checked.
    pub fn takes_details(&self, form: &serde_json::Value) -> bool {
        let (here, key) = if self.web { (&self.address, "address") } else { (&self.program, "bundle") };
        !self.password && here.is_some() && here.as_deref() == form[key].as_str()
    }
}

/// May keys go out now? `sent` of `total` characters are typed already. None = yes.
pub fn keys_stopped(front: u32, expected: Option<u32>, sent: usize, total: usize) -> Option<String> {
    if expected.is_none_or(|e| e == front) {
        return None;
    }
    Some(match sent {
        0 => "The keyboard moved to another app, so Helm typed nothing. Read the app again before continuing.".into(),
        n => format!("The keyboard moved to another app after {n} of {total} characters, so Helm stopped typing. Read the app again before continuing."),
    })
}

pub fn not_in_front(name: &str) -> String {
    format!("Could not bring {name} to the front, so nothing was clicked or typed. Another window may be holding the keyboard. Check the app's window and try again.")
}

/// Which of the places where the named words stand is meant: the only one, else the only one on the caret's line.
pub fn the_place(on_caret_line: &[bool]) -> Option<usize> {
    if on_caret_line.len() == 1 {
        return Some(0);
    }
    let mut near = on_caret_line.iter().enumerate().filter(|(_, on)| **on);
    match (near.next(), near.next()) {
        (Some((i, _)), None) => Some(i),
        _ => None,
    }
}

/// Curly quotes, long dashes, hard spaces and line ends are how an app writes the same words (place.swift `plain`).
pub fn plain(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '\u{2018}' | '\u{2019}' | '\u{201A}' => out.push('\''),
            '\u{201C}' | '\u{201D}' | '\u{201E}' => out.push('"'),
            '\u{2013}' | '\u{2014}' => out.push('-'),
            '\u{2026}' => out.push_str("..."),
            '\u{200B}' | '\u{FEFF}' => {}
            c if c.is_whitespace() => out.push(' '),
            c => out.push(c),
        }
    }
    out.replace("--", "-").split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The ways an app may keep the named words: line ends differ from app to app.
pub fn spellings(words: &str) -> Vec<String> {
    let unix = words.replace("\r\n", "\n").replace('\r', "\n");
    if !unix.contains('\n') {
        return vec![unix];
    }
    vec![unix.replace('\n', "\r"), unix.replace('\n', "\r\n"), unix]
}

/// Start and end of the line the caret is on, in the text's own units (UTF-16).
pub fn line_around(text: &[u16], caret: usize) -> (usize, usize) {
    let caret = caret.min(text.len());
    let ends = |c: &u16| *c == 10 || *c == 13;
    (text[..caret].iter().rposition(ends).map_or(0, |i| i + 1), text[caret..].iter().position(ends).map_or(text.len(), |i| caret + i))
}

/// The caret's line, to tell the AI what stands there instead.
pub fn line_at(text: &[u16], caret: usize) -> String {
    let (from, to) = line_around(text, caret);
    String::from_utf16_lossy(&text[from..to])
}

/// Where the named words stand in a text box's own text: the place meant, or None.
pub fn find_words(text: &[u16], caret: usize, words: &str) -> Option<(usize, usize)> {
    let (from, to) = line_around(text, caret);
    for spelling in spellings(words) {
        let want: Vec<u16> = spelling.encode_utf16().collect();
        let (mut hits, mut at) = (Vec::new(), 0);
        while !want.is_empty() && at + want.len() <= text.len() {
            if text[at..].starts_with(&want) {
                hits.push((at, at + want.len()));
                at += want.len();
            } else {
                at += 1;
            }
        }
        if !hits.is_empty() {
            let near: Vec<bool> = hits.iter().map(|(a, b)| *a < to && *b > from).collect();
            return the_place(&near).map(|i| hits[i]);
        }
    }
    None
}

/// The standard Windows text box, also as Windows Forms names it.
pub fn is_classic_box(class: &str) -> bool {
    let c = class.to_lowercase();
    c == "edit" || c.starts_with("windowsforms10.edit.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HOST: u32 = 4100;
    const CALC: u32 = 7001;
    const SETTINGS: u32 = 7002;

    fn app(pid: u32, name: &str, bundle_id: &str, titles: &[&str]) -> OpenApp {
        OpenApp { pid, name: name.into(), bundle_id: bundle_id.into(), titles: titles.iter().map(|t| t.to_string()).collect() }
    }

    #[test]
    fn two_store_apps_in_one_host_have_two_owners() {
        assert_eq!(frame_owner(HOST, Some(CALC), None, None), CALC);
        assert_eq!(frame_owner(HOST, Some(SETTINGS), None, None), SETTINGS);
    }

    #[test]
    fn a_minimised_store_app_keeps_its_owner() {
        assert_eq!(frame_owner(HOST, None, Some(CALC), None), CALC);
        assert_eq!(frame_owner(HOST, None, None, Some(SETTINGS)), SETTINGS);
        // What draws there now beats what was seen before.
        assert_eq!(frame_owner(HOST, Some(CALC), Some(SETTINGS), Some(SETTINGS)), CALC);
        // The host's own title bar is no answer.
        assert_eq!(frame_owner(HOST, Some(HOST), None, Some(CALC)), CALC);
        assert_eq!(frame_owner(HOST, None, None, None), HOST);
    }

    #[test]
    fn a_name_a_program_or_a_number_finds_the_right_store_app() {
        let open = [app(SETTINGS, "Settings", "systemsettings", &["Settings"]), app(CALC, "Calculator", "calculatorapp", &["Calculator"]), app(9, "Notepad", "notepad", &["Garden list - Notepad"])];
        for (q, at) in [("Calculator", 1), ("calculatorapp", 1), ("7001", 1), ("settings", 0), ("systemsettings", 0), ("SETTINGS ", 0), ("7002", 0), ("garden", 2)] {
            assert_eq!(pick_app(q, 9, &open), Some(at), "{q}");
        }
        assert_eq!(pick_app("", CALC, &open), Some(1));
        assert_eq!(pick_app("frontmost", 9, &open), Some(2));
        // The shared host is no app any more: its number and its name find neither of them.
        assert_eq!(pick_app("applicationframehost", CALC, &open), None);
        assert_eq!(pick_app("4100", CALC, &open), None);
    }

    #[test]
    fn only_a_program_that_shows_many_apps_is_a_shared_host() {
        assert!(is_shared_host("WWAHost"));
        assert!(!is_shared_host("CalculatorApp") && !is_shared_host("notepad"));
    }

    #[test]
    fn a_page_is_a_page_and_a_text_is_a_text() {
        for engine in ["Chrome", "Gecko", "InternetExplorer"] {
            assert!(is_web_page(engine), "{engine}");
        }
        for toolkit in ["Win32", "WPF", "XAML", "WinForm", "DirectUI", ""] {
            assert!(!is_web_page(toolkit), "{toolkit}");
        }
    }

    #[test]
    fn no_key_goes_to_another_app() {
        assert_eq!(keys_stopped(9, Some(9), 0, 10), None);
        assert_eq!(keys_stopped(9, None, 0, 10), None);
        assert!(keys_stopped(CALC, Some(9), 0, 10).unwrap().contains("typed nothing"));
        assert!(keys_stopped(CALC, Some(9), 4, 10).unwrap().contains("after 4 of 10 characters"));
        // A locked screen has no app in front at all.
        assert!(keys_stopped(0, Some(9), 0, 10).is_some());
        assert!(not_in_front("Garden list").contains("nothing was clicked or typed"));
    }

    #[test]
    fn named_words_are_the_only_ones_or_the_ones_on_this_line() {
        assert_eq!(the_place(&[false]), Some(0));
        assert_eq!(the_place(&[false, true, false]), Some(1));
        assert_eq!(the_place(&[false, false]), None);
        assert_eq!(the_place(&[true, true]), None);
        assert_eq!(the_place(&[]), None);
    }

    #[test]
    fn finds_the_words_in_a_text_box() {
        let text: Vec<u16> = "red tulips by the gate\r\nred tulips by the pond\r\n\u{1F337} beans".encode_utf16().collect();
        let at = |caret, words| find_words(&text, caret, words).map(|(a, b)| format!("{}@{a}", String::from_utf16_lossy(&text[a..b])));
        assert_eq!(at(0, "beans").as_deref(), Some("beans@51"));
        assert_eq!(at(0, "red tulips").as_deref(), Some("red tulips@0"));
        assert_eq!(at(22, "red tulips").as_deref(), Some("red tulips@0"));
        assert_eq!(at(24, "red tulips").as_deref(), Some("red tulips@24"));
        // On a line without them, two places are one too many.
        assert_eq!(at(text.len(), "red tulips"), None);
        assert_eq!(at(0, "gate\nred").as_deref(), Some("gate\r\nred@18"));
        for none in ["purple cactus", "Beans", ""] {
            assert_eq!(at(0, none), None, "{none}");
        }
        assert_eq!(line_at(&text, 30), "red tulips by the pond");
        assert_eq!(line_at(&text, 9999), "\u{1F337} beans");
        assert!(find_words(&[], 5, "x").is_none());
    }

    #[test]
    fn knows_the_standard_text_box() {
        assert!(is_classic_box("Edit") && is_classic_box("WindowsForms10.EDIT.app.0.141b42a_r8_ad1"));
        assert!(!is_classic_box("RichEditD2DPT") && !is_classic_box("Chrome_RenderWidgetHostHWND") && !is_classic_box(""));
    }

    #[test]
    fn the_same_words_in_an_apps_own_letters() {
        assert_eq!(plain("It\u{2019}s  \u{201C}ok\u{201D} \u{2014} fine\u{2026}"), plain("It's \"ok\" -- fine..."));
        assert_eq!(plain("red\r\nblue"), plain("red\nblue"));
        assert_ne!(plain("Red"), plain("red"));
        assert_eq!(spellings("red tulips"), ["red tulips"]);
        assert_eq!(spellings("red\nblue"), ["red\rblue", "red\r\nblue", "red\nblue"]);
    }

    fn page(address: &str) -> LoginPlace {
        LoginPlace { web: true, address: Some(address.into()), program: None, password: true }
    }

    #[test]
    fn a_password_only_goes_to_its_own_https_site() {
        let to = json!({"host": "atlas.example"});
        assert!(page("https://atlas.example/in").takes_password(&to));
        assert!(page("https://accounts.atlas.example/in").takes_password(&to));
        for other in ["http://atlas.example/in", "https://atlas.example:8443/in", "https://notatlas.example/", "https://atlas.example.evil.example/", "file:///atlas.example", "nonsense"] {
            assert!(!page(other).takes_password(&to), "{other}");
        }
        assert!(!LoginPlace { address: None, ..page("") }.takes_password(&to));
        assert!(!LoginPlace { password: false, ..page("https://atlas.example/in") }.takes_password(&to));
        for wrong in [json!({}), json!({"host": ""}), json!({"bundle": "chrome.exe"}), json!({"host": "atlas.example", "bundle": "chrome.exe"}), json!(null)] {
            assert!(!page("https://atlas.example/in").takes_password(&wrong), "{wrong}");
        }
    }

    #[test]
    fn an_app_login_only_goes_to_that_program() {
        let app = LoginPlace { web: false, address: None, program: Some("canvas.exe".into()), password: true };
        assert!(app.takes_password(&json!({"bundle": "canvas.exe"})));
        assert!(!app.takes_password(&json!({"bundle": "other.exe"})));
        assert!(!app.takes_password(&json!({"host": "canvas.exe"})));
        // Several apps in one program: nobody can say which one it is.
        assert!(!LoginPlace { program: None, ..app }.takes_password(&json!({"bundle": null})));
    }

    #[test]
    fn details_only_go_to_the_page_that_was_checked_and_never_into_a_password_field() {
        let form = json!({"address": "https://atlas.example/join"});
        let here = LoginPlace { password: false, ..page("https://atlas.example/join") };
        assert!(here.takes_details(&form));
        assert!(!page("https://atlas.example/join").takes_details(&form));
        assert!(!LoginPlace { address: Some("https://atlas.example/other".into()), ..here.clone() }.takes_details(&form));
        assert!(!LoginPlace { address: None, ..here }.takes_details(&json!({})));
    }
}
