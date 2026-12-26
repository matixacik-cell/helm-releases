//! Reading an app as a compact text list: a port of Walker, render and diff in
//! src/main/computer/native/tree.swift. Any platform's accessibility API feeds it through `Source`, in the
//! Mac's role names, so what the AI reads is the same on both systems. Runs on fixtures in tests.

use crate::computer_whole::{whole_text, Whole, WHOLE_ALL};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn empty(&self) -> bool {
        self.w <= 0.0 || self.h <= 0.0
    }

    pub fn intersects(&self, o: &Rect) -> bool {
        !self.empty() && !o.empty() && self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h
    }

    pub fn intersection(&self, o: &Rect) -> Option<Rect> {
        if !self.intersects(o) {
            return None;
        }
        let x = self.x.max(o.x);
        let y = self.y.max(o.y);
        Some(Rect { x, y, w: (self.x + self.w).min(o.x + o.w) - x, h: (self.y + self.h).min(o.y + o.h) - y })
    }

    #[cfg(windows)]
    pub fn holds(&self, (x, y): (f64, f64)) -> bool {
        !self.empty() && x >= self.x && y >= self.y && x < self.x + self.w && y < self.y + self.h
    }

    #[cfg(windows)]
    pub fn middle(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
}

pub struct Attrs<E> {
    pub role: String,
    pub subrole: String,
    pub title: Option<String>,
    pub desc: Option<String>,
    pub value: Option<String>,
    pub num_value: Option<f64>,
    pub enabled: bool,
    pub focused: bool,
    pub selected: bool,
    pub frame: Option<Rect>,
    pub children: Vec<E>,
    pub visible_children: Option<Vec<E>>,
    pub placeholder: Option<String>,
    pub help: Option<String>,
    /// A web page's address, without sign-in, query and fragment.
    pub address: Option<String>,
}

impl<E> Default for Attrs<E> {
    fn default() -> Self {
        Attrs { role: String::new(), subrole: String::new(), title: None, desc: None, value: None, num_value: None, enabled: true, focused: false, selected: false, frame: None, children: Vec::new(), visible_children: None, placeholder: None, help: None, address: None }
    }
}

pub trait Source<E> {
    fn read(&self, el: &E) -> Option<Attrs<E>>;
    fn id_of(&self, el: &E) -> String;
    /// Where the part of a long text that is on screen begins (UTF-16 units).
    fn visible_from(&self, _el: &E) -> usize {
        0
    }
}

pub fn is_secure<E>(a: &Attrs<E>) -> bool {
    a.subrole == "AXSecureTextField" || a.role == "AXSecureTextField"
}

pub fn short_role<E>(a: &Attrs<E>) -> String {
    match a.subrole.as_str() {
        "AXSecureTextField" => return "password".into(),
        "AXSearchField" => return "searchfield".into(),
        "AXSwitch" => return "switch".into(),
        "AXTabButton" => return "tab".into(),
        "AXTab" if a.role == "AXRadioButton" => return "tab".into(),
        _ => {}
    }
    let short = match a.role.as_str() {
        "AXButton" => "button", "AXCheckBox" => "checkbox", "AXRadioButton" => "radio", "AXTextField" => "textfield",
        "AXTextArea" => "textarea", "AXPopUpButton" => "popup", "AXComboBox" => "combobox", "AXSlider" => "slider",
        "AXLink" => "link", "AXMenuItem" => "menuitem", "AXMenuButton" => "menubutton", "AXMenuBarItem" => "menu",
        "AXMenuBar" => "menubar", "AXMenu" => "menu-list", "AXDisclosureTriangle" => "disclosure", "AXIncrementor" => "stepper",
        "AXColorWell" => "colorwell", "AXRow" => "row", "AXTable" => "table", "AXOutline" => "outline", "AXList" => "list",
        "AXBrowser" => "browser", "AXToolbar" => "toolbar", "AXTabGroup" => "tabs", "AXStaticText" => "text", "AXImage" => "image", "AXCanvas" => "canvas",
        "AXWebArea" => "web", "AXHeading" => "heading", "AXSheet" => "sheet", "AXDialog" => "dialog", "AXWindow" => "window",
        "AXDockItem" => "dockitem", "AXPopover" => "popover", "AXSegmentedControl" => "segments", "AXDateField" => "datefield",
        "AXTimeField" => "timefield", "AXLevelIndicator" => "level", "AXProgressIndicator" => "progress", "AXGroup" => "group",
        "AXRadioGroup" => "radiogroup", "AXSplitGroup" => "split", "AXScrollArea" => "scroll", "AXCell" => "cell",
        "AXApplication" => "app", "AXDrawer" => "drawer", "AXRuler" => "ruler", "AXGrid" => "grid", "AXHandle" => "handle",
        other => return other.strip_prefix("AX").unwrap_or(other).to_lowercase(),
    };
    short.to_string()
}

pub fn is_interactive(r: &str) -> bool {
    matches!(r, "AXButton" | "AXCheckBox" | "AXRadioButton" | "AXTextField" | "AXTextArea" | "AXPopUpButton" | "AXComboBox" | "AXSlider" | "AXLink" | "AXMenuItem" | "AXMenuButton" | "AXMenuBarItem" | "AXDisclosureTriangle" | "AXIncrementor" | "AXColorWell" | "AXRow" | "AXDockItem" | "AXDateField" | "AXTimeField" | "AXSegmentedControl" | "AXCell")
}

fn is_flatten(r: &str) -> bool {
    matches!(r, "AXMenu" | "AXGroup" | "AXScrollArea" | "AXSplitGroup" | "AXLayoutArea" | "AXLayoutItem" | "AXUnknown" | "AXMatte" | "AXCell" | "AXRadioGroup" | "AXGrid" | "")
}

pub fn is_skip(r: &str) -> bool {
    matches!(r, "AXScrollBar" | "AXSplitter" | "AXGrowArea" | "AXValueIndicator" | "AXColumn" | "AXRuler" | "AXHandle")
}

fn is_heading(r: &str) -> bool {
    matches!(r, "AXToolbar" | "AXTabGroup" | "AXTable" | "AXOutline" | "AXList" | "AXBrowser" | "AXWebArea" | "AXSheet" | "AXDialog" | "AXPopover" | "AXMenuBar" | "AXDrawer" | "AXWindow")
}

pub fn clip(s: &str, n: usize) -> String {
    let one = s.replace('\r', " ");
    if one.chars().count() <= n {
        return one;
    }
    let mut out: String = one.chars().take(n - 1).collect();
    out.push('…');
    out
}

pub fn quote(s: &str, n: usize) -> String {
    format!("\"{}\"", clip(s, n).replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n"))
}

pub fn label_of<E>(a: &Attrs<E>) -> Option<String> {
    if a.role == "AXStaticText" || a.role == "AXHeading" {
        return a.value.clone().or_else(|| a.title.clone()).or_else(|| a.desc.clone());
    }
    a.title.clone().or_else(|| a.desc.clone()).or_else(|| if is_interactive(&a.role) { a.placeholder.clone().or_else(|| a.help.clone()) } else { None })
}

#[derive(Clone, Debug)]
pub struct Node {
    pub id: String,
    pub depth: i64,
    pub line: String,
    pub role: String,
}

#[derive(Clone, Copy)]
pub struct TreeOptions {
    pub max_nodes: usize,
    pub max_depth: usize,
    pub deadline: Instant,
    pub menus: bool,
    /// Helm reads a form to fill it: every field, also one in a list row.
    pub forms: bool,
    /// Also collect the words of the texts the list cuts.
    pub whole: bool,
}

impl Default for TreeOptions {
    fn default() -> Self {
        TreeOptions { max_nodes: 300, max_depth: 40, deadline: Instant::now() + Duration::from_millis(1200), menus: false, whole: false, forms: false }
    }
}

pub fn tree_options(req: &Value) -> TreeOptions {
    let mut o = TreeOptions::default();
    o.forms = req["forms"].as_bool() == Some(true);
    if o.forms {
        o.deadline = Instant::now() + Duration::from_secs(3);
    }
    if let Some(n) = req["max_nodes"].as_i64() {
        o.max_nodes = n.clamp(20, if o.forms { 12_000 } else { 1500 }) as usize;
    }
    if let Some(d) = req["max_depth"].as_i64() {
        o.max_depth = d.clamp(2, 60) as usize;
    }
    if let Some(m) = req["menus"].as_bool() {
        o.menus = m;
    }
    o.whole = req["whole"].as_bool() == Some(true);
    o
}

fn is_blank(s: &str) -> bool {
    s.trim().is_empty()
}

/// Long lists: only the rows on screen, where the system names them.
fn kids_of<E>(a: &Attrs<E>) -> &Vec<E> {
    if matches!(a.role.as_str(), "AXTable" | "AXOutline" | "AXList" | "AXBrowser" | "AXGrid") { a.visible_children.as_ref().unwrap_or(&a.children) } else { &a.children }
}

pub struct Walker<'a, E> {
    pub nodes: Vec<Node>,
    pub opts: TreeOptions,
    pub truncated: usize,
    pub focused_id: Option<String>,
    pub elements: usize,
    pub whole: Vec<Whole>,
    whole_left: usize,
    web_depth: usize,
    src: &'a dyn Source<E>,
}

impl<'a, E> Walker<'a, E> {
    pub fn new(src: &'a dyn Source<E>, opts: TreeOptions) -> Self {
        Walker { nodes: Vec::new(), opts, truncated: 0, focused_id: None, elements: 0, whole: Vec::new(), whole_left: WHOLE_ALL, web_depth: 0, src }
    }

    fn add(&mut self, el: &E, a: &Attrs<E>, depth: i64, label: Option<&str>) {
        let id = self.src.id_of(el);
        // Only what is there to be read: a button, link, row or one-line field stays short, a password is never asked.
        if self.opts.whole && !is_secure(a) {
            let area = a.role == "AXTextArea";
            let source = if area { a.value.as_deref() } else if matches!(a.role.as_str(), "AXStaticText" | "AXHeading" | "AXGroup") { label } else { None };
            if let Some(w) = source.and_then(|s| whole_text(&id, s, area, || self.src.visible_from(el), self.whole_left)) {
                self.whole_left -= w.text.encode_utf16().count().min(self.whole_left);
                self.whole.push(w);
            }
        }
        let mut parts = vec![format!("{id} {}", short_role(a))];
        if let Some(l) = label.filter(|l| !l.is_empty()) {
            parts.push(quote(l, 80));
        }
        if !is_secure(a) {
            if a.role == "AXCheckBox" || a.role == "AXRadioButton" || a.subrole == "AXSwitch" || a.subrole == "AXToggle" {
                if let Some(n) = a.num_value {
                    parts.push(if n >= 1.0 { "on".into() } else { "off".into() });
                }
            } else if matches!(a.role.as_str(), "AXSlider" | "AXIncrementor" | "AXLevelIndicator" | "AXProgressIndicator") {
                if let Some(n) = a.num_value {
                    parts.push(format!("= {}", if n == n.round() { format!("{}", n as i64) } else { format!("{n:.2}") }));
                }
            } else if a.role != "AXStaticText" && a.role != "AXHeading" && a.value.is_some() && a.value.as_deref() != label {
                parts.push(format!("= {}", quote(a.value.as_deref().unwrap_or(""), 120)));
            } else if matches!(a.role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox") && a.value.is_none() {
                parts.push("= \"\"".into());
            }
        } else {
            parts.push("(password field)".into());
        }
        if let Some(url) = &a.address {
            parts.push(format!("url {}", quote(url, 512)));
        }
        if a.focused {
            parts.push("focused".into());
            self.focused_id = Some(id.clone());
        }
        if a.selected {
            parts.push("selected".into());
        }
        if !a.enabled && is_interactive(&a.role) {
            parts.push("disabled".into());
        }
        self.nodes.push(Node { id, depth, line: parts.join(" "), role: a.role.clone() });
    }

    fn row_texts(&mut self, el: &E, depth: usize, texts: &mut Vec<String>) {
        if depth >= 4 || texts.len() >= 3 {
            return;
        }
        let Some(a) = self.src.read(el) else { return };
        self.elements += 1;
        if a.role == "AXStaticText" || a.role == "AXTextField" {
            if let Some(t) = a.value.clone().or_else(|| a.title.clone()).filter(|t| !is_blank(t)) {
                if !texts.contains(&t) {
                    texts.push(t);
                }
                return;
            }
        }
        if a.role == "AXImage" && texts.is_empty() {
            if let Some(t) = &a.desc {
                texts.push(t.clone());
            }
        }
        for c in &a.children {
            self.row_texts(c, depth + 1, texts);
        }
    }

    pub fn walk(&mut self, el: &E, depth: usize, printed: i64, clip_rect: Option<Rect>, parent_label: Option<&str>, in_row: bool) {
        if self.nodes.len() >= self.opts.max_nodes {
            self.truncated += 1;
            return;
        }
        if depth > self.opts.max_depth || Instant::now() > self.opts.deadline {
            self.truncated += 1;
            return;
        }
        let Some(a) = self.src.read(el) else { return };
        self.elements += 1;
        if is_skip(&a.role) || (a.role == "AXMenuBar" && !self.opts.menus) {
            return;
        }
        let mut clip_next = clip_rect;
        if let Some(f) = a.frame {
            if f.w <= 0.0 || f.h <= 0.0 {
                if a.children.is_empty() && a.role != "AXMenuItem" {
                    return;
                }
            } else if clip_rect.is_some_and(|c| !c.intersects(&f)) {
                return;
            }
            if matches!(a.role.as_str(), "AXScrollArea" | "AXWindow" | "AXSheet") {
                match clip_rect {
                    Some(c) => match c.intersection(&f) {
                        Some(i) => clip_next = Some(i),
                        None => return,
                    },
                    None => clip_next = Some(f),
                }
            }
        }
        let kids = kids_of(&a);
        let label = label_of(&a);
        let l = label.as_deref();

        // Something to draw on or a picture: its size is what counts, not its name.
        if a.role == "AXCanvas" || a.role == "AXImage" || self.web_depth > 0 && a.role == "AXGroup" && kids.is_empty() {
            let seen = a.frame.filter(|f| !f.empty()).and_then(|f| clip_next.map_or(Some(f), |c| c.intersection(&f)));
            if let Some(v) = seen.filter(|v| a.role == "AXCanvas" || v.w >= 160.0 && v.h >= 120.0) {
                let id = self.src.id_of(el);
                self.nodes.push(Node { line: format!("{id} canvas {}x{}", v.w as i64, v.h as i64), id, depth: printed, role: "AXCanvas".into() });
                return;
            }
        }
        let web = usize::from(a.role == "AXWebArea");
        self.web_depth += web;
        self.inside(el, &a, l, depth, printed, clip_next, parent_label, in_row);
        self.web_depth -= web;
    }

    #[allow(clippy::too_many_arguments)]
    fn inside(&mut self, el: &E, a: &Attrs<E>, l: Option<&str>, depth: usize, printed: i64, clip_next: Option<Rect>, parent_label: Option<&str>, in_row: bool) {
        let kids = kids_of(a);
        let label = l;
        if a.role == "AXRow" {
            let mut texts = Vec::new();
            if label.is_none() {
                for c in &a.children {
                    self.row_texts(c, 0, &mut texts);
                }
            }
            let row_label = label.map(str::to_string).unwrap_or_else(|| texts.iter().take(3).cloned().collect::<Vec<_>>().join(" · "));
            self.add(el, a, printed, Some(&row_label));
            for c in &a.children {
                self.walk(c, depth + 1, printed + 1, clip_next, Some(&row_label), !self.opts.forms);
            }
            return;
        }
        if in_row && matches!(a.role.as_str(), "AXStaticText" | "AXTextField" | "AXImage") {
            return;
        }
        if a.role == "AXStaticText" || a.role == "AXHeading" {
            match l.filter(|t| !is_blank(t) && Some(*t) != parent_label) {
                Some(t) => self.add(el, a, printed, Some(t)),
                None => {
                    if a.role == "AXHeading" {
                        for c in kids {
                            self.walk(c, depth + 1, printed, clip_next, parent_label, in_row);
                        }
                    }
                }
            }
            return;
        }
        if a.role == "AXImage" {
            if let Some(t) = l.filter(|t| Some(*t) != parent_label) {
                self.add(el, a, printed, Some(t));
            }
            return;
        }
        if a.role == "AXMenuItem" && label.is_none() && a.children.is_empty() {
            return;
        }
        if is_interactive(&a.role) && a.role != "AXCell" {
            self.add(el, a, printed, l);
            if matches!(a.role.as_str(), "AXButton" | "AXMenuItem" | "AXLink" | "AXDockItem" | "AXCheckBox" | "AXRadioButton") {
                if label.is_none() || a.role == "AXLink" {
                    for c in kids {
                        self.walk(c, depth + 1, printed + 1, clip_next, l, in_row);
                    }
                }
                return;
            }
            for c in kids {
                self.walk(c, depth + 1, printed + 1, clip_next, l, in_row);
            }
            return;
        }
        if is_heading(&a.role) || (is_flatten(&a.role) && label.is_some() && a.role != "AXCell" && !in_row) {
            let before = self.nodes.len();
            self.add(el, a, printed, l);
            for c in kids {
                self.walk(c, depth + 1, printed + 1, clip_next, l, in_row);
            }
            if self.nodes.len() == before + 1 && !matches!(a.role.as_str(), "AXSheet" | "AXDialog" | "AXWebArea" | "AXWindow") && a.subrole != "AXDialog" {
                self.nodes.pop();
            }
            return;
        }
        for c in kids {
            self.walk(c, depth + 1, printed, clip_next, l.or(parent_label), in_row);
        }
    }

    /// The window line itself is the header: it leaves the list, and what was under it moves up.
    pub fn drop_root(&mut self, role: &str) {
        if self.nodes.first().is_some_and(|n| n.role == role) {
            self.nodes.remove(0);
            for n in &mut self.nodes {
                n.depth = (n.depth - 1).max(0);
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct Snapshot {
    pub pid: u32,
    pub window: String,
    pub nodes: Vec<Node>,
    pub header: String,
    pub truncated: usize,
    pub focused_id: Option<String>,
    pub elements: usize,
    pub whole: Vec<Whole>,
}

pub fn whole_json(w: &Whole) -> Value {
    let mut out = json!({"id": w.id, "text": w.text});
    for (key, more) in [("before", w.before), ("after", w.after)] {
        if more {
            out[key] = json!(true);
        }
    }
    out
}

pub fn render(s: &Snapshot) -> String {
    let mut lines = vec![format!("{}{}", s.header, s.focused_id.as_ref().map(|f| format!(" · focused {f}")).unwrap_or_default())];
    for n in &s.nodes {
        lines.push(format!("{}{}", "  ".repeat(n.depth as usize), n.line));
    }
    if s.nodes.is_empty() {
        lines.push("(nothing readable here: try a screenshot)".into());
    }
    if s.truncated > 0 {
        lines.push(format!("… more not shown (list cut at {} items: ask for one window, or max_nodes up to 1500)", s.nodes.len()));
    }
    lines.join("\n")
}

pub const NOTHING_CHANGED: &str = "Nothing changed on screen.";

pub fn diff(before: Option<&Snapshot>, after: &Snapshot) -> String {
    let Some(before) = before else { return render(after) };
    let mut out: Vec<String> = Vec::new();
    if before.pid != after.pid || before.window != after.window {
        out.push(format!("Now in {}", after.header));
    }
    let first_wins = |nodes: &[Node]| {
        let mut m: HashMap<String, String> = HashMap::new();
        for n in nodes {
            m.entry(n.id.clone()).or_insert_with(|| n.line.clone());
        }
        m
    };
    let old = first_wins(&before.nodes);
    let new = first_wins(&after.nodes);
    let added: Vec<&Node> = after.nodes.iter().filter(|n| !old.contains_key(&n.id)).collect();
    let removed: Vec<&Node> = before.nodes.iter().filter(|n| !new.contains_key(&n.id)).collect();
    let changed: Vec<&Node> = after.nodes.iter().filter(|n| old.get(&n.id).is_some_and(|l| *l != n.line)).collect();
    if !added.is_empty() {
        let base = added.iter().map(|n| n.depth).min().unwrap_or(0);
        out.push(format!("New ({}):", added.len()));
        for n in added.iter().take(25) {
            out.push(format!("  {}{}", "  ".repeat((n.depth - base).max(0) as usize), n.line));
        }
        if added.len() > 25 {
            out.push(format!("  … {} more (read the tree to see all)", added.len() - 25));
        }
    }
    if !changed.is_empty() {
        out.push("Changed:".into());
        for n in changed.iter().take(10) {
            let was: String = old.get(&n.id).map(|l| l.chars().skip(n.id.chars().count() + 1).collect()).unwrap_or_default();
            out.push(format!("  {}   (was: {was})", n.line));
        }
        if changed.len() > 10 {
            out.push(format!("  … {} more", changed.len() - 10));
        }
    }
    if !removed.is_empty() {
        let names: Vec<&str> = removed.iter().take(6).map(|n| n.line.as_str()).collect();
        out.push(format!("Gone ({}): {}{}", removed.len(), names.join("; "), if removed.len() > 6 { "; …" } else { "" }));
    }
    if before.focused_id != after.focused_id {
        if let Some(line) = after.focused_id.as_ref().and_then(|f| new.get(f)) {
            out.push(format!("Focus: {line}"));
        }
    }
    if out.is_empty() {
        NOTHING_CHANGED.to_string()
    } else {
        out.join("\n")
    }
}

/// A page's address without sign-in, query and fragment (the Mac's forms.swift pageAddress). None for anything but a site.
pub fn page_address(raw: &str) -> Option<String> {
    let mut u = url::Url::parse(raw.trim()).ok()?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none_or(str::is_empty) {
        return None;
    }
    let _ = u.set_username("");
    let _ = u.set_password(None);
    u.set_query(None);
    u.set_fragment(None);
    Some(u.to_string())
}

/// 13-19 digits (spaces and dashes allowed) that pass the Luhn check.
pub fn looks_like_card(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // Greedy, the way (?:\d[ -]?){13,19} is.
        let mut j = i;
        let mut digits: Vec<u32> = Vec::new();
        while j < chars.len() && digits.len() < 19 && chars[j].is_ascii_digit() {
            digits.push(chars[j] as u32 - '0' as u32);
            j += 1;
            if j < chars.len() && (chars[j] == ' ' || chars[j] == '-') {
                j += 1;
            }
        }
        if digits.len() >= 13 {
            let sum: u32 = digits.iter().rev().enumerate().map(|(k, d)| if k % 2 == 1 { let x = d * 2; if x > 9 { x - 9 } else { x } } else { *d }).sum();
            if sum % 10 == 0 {
                return true;
            }
            i = j.max(i + 1);
        } else {
            i = j.max(i + 1);
        }
    }
    false
}

// ------------------------------------------------------------------ fixtures

struct FakeEl(Value);

struct FakeSource;

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v[key].as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

impl Source<FakeEl> for FakeSource {
    fn visible_from(&self, el: &FakeEl) -> usize {
        el.0["visibleFrom"].as_u64().unwrap_or(0) as usize
    }

    fn id_of(&self, el: &FakeEl) -> String {
        el.0["id"].as_str().unwrap_or("f?").to_string()
    }

    fn read(&self, el: &FakeEl) -> Option<Attrs<FakeEl>> {
        let j = &el.0;
        let kids = |key: &str| j[key].as_array().map(|a| a.iter().cloned().map(FakeEl).collect::<Vec<_>>());
        Some(Attrs {
            role: j["role"].as_str().unwrap_or("").to_string(),
            subrole: j["subrole"].as_str().unwrap_or("").to_string(),
            title: j["title"].as_str().map(str::to_string),
            desc: j["desc"].as_str().map(str::to_string),
            value: j["value"].as_str().map(str::to_string),
            num_value: j["num"].as_f64(),
            enabled: j["enabled"].as_bool().unwrap_or(true),
            focused: j["focused"].as_bool().unwrap_or(false),
            selected: j["selected"].as_bool().unwrap_or(false),
            placeholder: opt_str(j, "placeholder"),
            help: None,
            address: opt_str(j, "url").and_then(|u| page_address(&u)),
            frame: j["frame"].as_array().filter(|f| f.len() == 4).map(|f| Rect { x: f[0].as_f64().unwrap_or(0.0), y: f[1].as_f64().unwrap_or(0.0), w: f[2].as_f64().unwrap_or(0.0), h: f[3].as_f64().unwrap_or(0.0) }),
            children: kids("children").unwrap_or_default(),
            visible_children: kids("visible"),
        })
    }
}

fn fixture_snapshot(j: &Value) -> Snapshot {
    let root = FakeEl(j["root"].clone());
    let mut o = TreeOptions::default();
    if let Some(n) = j["max_nodes"].as_u64() {
        o.max_nodes = n as usize;
    }
    o.menus = j["menus"].as_bool().unwrap_or(true);
    o.whole = j["whole"].as_bool() == Some(true);
    o.deadline = Instant::now() + Duration::from_secs(5);
    let src = FakeSource;
    let mut w = Walker::new(&src, o);
    w.walk(&root, 0, 0, None, None, false);
    w.drop_root("AXWindow");
    let title = root.0["title"].as_str().unwrap_or("").to_string();
    Snapshot { pid: 0, header: format!("Fixture · window {}", quote(&title, 60)), window: title, nodes: w.nodes, truncated: w.truncated, focused_id: w.focused_id, elements: w.elements, whole: w.whole }
}

/// `--compact-fixture` (stdin {root}) prints {text}; `--diff-fixture` (stdin {before, after}) prints {text}.
pub fn run_fixture(mode: &str, input: &str) -> Result<String, String> {
    let j: Value = serde_json::from_str(input).map_err(|_| "bad fixture".to_string())?;
    let mut whole = Vec::new();
    let text = if mode == "--diff-fixture" {
        let wrap = |v: &Value| json!({ "root": v });
        let before = fixture_snapshot(&wrap(&j["before"]));
        let after = fixture_snapshot(&wrap(&j["after"]));
        diff(Some(&before), &after)
    } else {
        let s = fixture_snapshot(&j);
        whole = s.whole.iter().map(whole_json).collect();
        render(&s)
    };
    Ok(if whole.is_empty() { json!({ "text": text }) } else { json!({ "text": text, "whole": whole }) }.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cards_pass_luhn_only() {
        assert!(looks_like_card("pay 4242 4242 4242 4242 now"));
        assert!(looks_like_card("4111-1111-1111-1111"));
        assert!(!looks_like_card("4242 4242 4242 4241"));
        assert!(!looks_like_card("order 12345"));
    }

    #[test]
    fn an_address_never_carries_a_sign_in_or_a_query() {
        assert_eq!(page_address("https://ann:secret@shop.example/cart?token=abc#pay").as_deref(), Some("https://shop.example/cart"));
        assert_eq!(page_address("http://127.0.0.1:8080/plants").as_deref(), Some("http://127.0.0.1:8080/plants"));
        for none in ["file:///C:/Users/ann/plan.html", "about:blank", "edge://settings", "", "Garden plan"] {
            assert_eq!(page_address(none), None, "{none}");
        }
    }

    #[test]
    fn long_labels_are_clipped_and_quoted() {
        assert_eq!(quote("a\"b\nc", 80), "\"a\\\"b\\nc\"");
        assert_eq!(clip("abcdef", 4), "abc…");
    }
}
