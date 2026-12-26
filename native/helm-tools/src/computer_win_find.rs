//! Everything in a window, also what is scrolled out of view, as names only (`outline`), and one of those things brought
//! into view (`reveal`): the Mac's find.swift. Neither presses, selects or types anything. `go` opens another part of
//! the window (a sidebar row, a tab, a link of a page's own navigation) and nothing else.

use super::*;
use crate::computer_find::{address_parts, does_something, is_search, is_settings_link, link_of, menu_name, opens_settings, PAGES};
use crate::computer_tree::{is_interactive, is_skip, short_role};

const EM_LINESCROLL: u32 = 0x00B6;
const EM_LINEFROMCHAR: u32 = 0x00C9;

struct Item {
    el: IUIAutomationElement,
    /// A line of a text: where it starts in it.
    line: Option<usize>,
}

/// A way to another part of the window.
struct Place {
    el: IUIAutomationElement,
    label: String,
    kind: &'static str,
    selected: bool,
    web: bool,
}

struct Row {
    kind: String,
    text: String,
    heading: i64,
    shown: bool,
}

struct Outline {
    stamp: i64,
    items: Vec<Item>,
    places: Vec<Place>,
    search: Option<IUIAutomationElement>,
}

/// The last outline of each app. `reveal` and `go` take a number from exactly that one.
#[derive(Default)]
pub struct Maps {
    stamp: i64,
    last: HashMap<u32, Rc<Outline>>,
    settings: HashMap<u32, isize>,
    searched: HashMap<u32, IUIAutomationElement>,
}

/// The window the person would see: a dialog of the app before the window behind it.
fn front_window(pid: u32) -> Option<HWND> {
    let main = windows_of(pid).first()?.hwnd;
    let popup = unsafe { GetLastActivePopup(main) };
    Some(if !popup.is_invalid() && unsafe { IsWindowVisible(popup) }.as_bool() { popup } else { main })
}

fn title_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    unsafe { GetWindowTextW(hwnd, &mut buf) };
    wide_text(&buf)
}

/// Every command of a classic menu bar with its number. No menu is opened.
fn menu_commands(hwnd: HWND) -> Vec<(Vec<String>, u32)> {
    fn walk(menu: HMENU, path: &[String], out: &mut Vec<(Vec<String>, u32)>) {
        let n = unsafe { GetMenuItemCount(Some(menu)) }.clamp(0, 60);
        for i in 0..n {
            let mut buf = [0u16; 160];
            let got = unsafe { GetMenuStringW(menu, i as u32, Some(&mut buf), MF_BYPOSITION) };
            let name = menu_name(&wide_text(&buf));
            if got <= 0 || name.is_empty() || out.len() >= 400 {
                continue;
            }
            let full: Vec<String> = path.iter().cloned().chain([name]).collect();
            let sub = unsafe { GetSubMenu(menu, i) };
            if sub.is_invalid() {
                out.push((full, unsafe { GetMenuItemID(menu, i) }));
            } else if path.len() < 3 {
                walk(sub, &full, out);
            }
        }
    }
    let mut out = Vec::new();
    let bar = unsafe { GetMenu(hwnd) };
    if !bar.is_invalid() {
        walk(bar, &[], &mut out);
    }
    out
}

struct Outliner<'a> {
    ui: &'a Ui,
    cache: &'a IUIAutomationCacheRequest,
    job: &'a Job,
    end: Instant,
    limit: usize,
    rows: Vec<Row>,
    items: Vec<Item>,
    places: Vec<Place>,
    search: Option<IUIAutomationElement>,
    typed: bool,
    /// A password field is in this window, in view or not.
    secret: bool,
    window: Rect,
    page: Option<String>,
    elements: usize,
    cut: bool,
    empty_page: bool,
    heading: i64,
    later: Vec<(El, Option<Rect>, usize)>,
}

#[derive(Clone, Copy, Default)]
struct Where<'a> {
    parent: Option<&'a str>,
    clip: Option<Rect>,
    depth: usize,
    web: bool,
    nav: Option<&'static str>,
}

impl Outliner<'_> {
    fn add(&mut self, el: &IUIAutomationElement, kind: &str, label: &str, shown: bool, line: Option<usize>) {
        let text = clip(&label.split_whitespace().collect::<Vec<_>>().join(" "), 160);
        if text.is_empty() {
            return;
        }
        self.rows.push(Row { kind: kind.into(), text, heading: self.heading, shown });
        self.items.push(Item { el: el.clone(), line });
        if kind == "heading" {
            self.heading = self.rows.len() as i64 - 1;
        }
    }

    /// What was found inside a row or an unnamed control becomes one line, named after all of it.
    fn join(&mut self, start: usize, el: &IUIAutomationElement, kind: &str, shown: bool, mark: &str) {
        let inner = &self.rows[start..];
        // A whole page built as one row keeps its own lines.
        if inner.is_empty() || inner.len() > 6 {
            return;
        }
        let mut names: Vec<String> = Vec::new();
        for r in inner {
            if !names.contains(&r.text) {
                names.push(r.text.clone());
            }
        }
        self.rows.truncate(start);
        self.items.truncate(start);
        if self.heading >= start as i64 {
            self.heading = -1;
        }
        self.add(el, kind, &names.join(mark), shown, None);
    }

    /// Which part of the window leads somewhere else, judged by what it is and where it stands.
    fn leads(&self, el: &IUIAutomationElement, a: &Attrs<El>, kids: &[El], web: bool) -> Option<&'static str> {
        if web && matches!(prop(el, UIA_LandmarkTypePropertyId), Prop::Int(n) if n == UIA_NavigationLandmarkTypeId.0) {
            return Some("link");
        }
        if a.role == "AXTabGroup" {
            // Tabs that can be closed are open documents, not parts of the window.
            let closable = !web && kids.iter().filter(|k| unsafe { k.0.CachedControlType() }.is_ok_and(|t| t == UIA_TabItemControlTypeId)).take(1)
                .any(|k| self.ui.children(&k.0).iter().any(|c| unsafe { c.0.CachedControlType() }.is_ok_and(|t| t == UIA_ButtonControlTypeId)));
            return (!closable).then_some("tab");
        }
        if !web && matches!(a.role.as_str(), "AXOutline" | "AXTable" | "AXList") && self.window.w > 400.0 {
            let f = a.frame?;
            return (f.x - self.window.x < 40.0 && f.w < self.window.w * 0.45 && f.h > self.window.h * 0.4).then_some("sidebar");
        }
        // Windows Settings: a column of rows down the left side, in nothing that calls itself a list.
        if !web && matches!(a.role.as_str(), "AXGroup" | "AXWindow" | "AXScrollArea") && self.window.w > 400.0 {
            let rows: Vec<Rect> = kids.iter().filter(|k| unsafe { k.0.CachedControlType() }.is_ok_and(|t| t == UIA_ListItemControlTypeId || t == UIA_TreeItemControlTypeId))
                .filter_map(|k| unsafe { k.0.CachedBoundingRectangle() }.ok()).map(logical).filter(|f| !f.empty()).collect();
            let column = rows.len() > 3 && rows.iter().all(|f| f.x - self.window.x < 40.0 && f.w < self.window.w * 0.45);
            let (first, last) = (rows.first()?, rows.last()?);
            return (column && last.y + last.h - first.y > self.window.h * 0.4).then_some("sidebar");
        }
        None
    }

    fn place(&mut self, el: &IUIAutomationElement, a: &Attrs<El>, nav: Option<&'static str>, web: bool, row: usize) {
        let Some(kind) = nav else { return };
        if self.rows.len() != row + 1 || self.places.len() >= 60 {
            return;
        }
        let label = self.rows[row].text.clone();
        let fits = match kind {
            "sidebar" => a.role == "AXRow",
            "tab" => a.role == "AXRadioButton",
            _ => matches!(a.role.as_str(), "AXLink" | "AXButton" | "AXRadioButton"),
        };
        if !fits || label.chars().count() > 80 || self.places.iter().any(|p| p.label == label) || does_something(&label) {
            return;
        }
        let mut selected = a.selected || a.role == "AXRadioButton" && a.num_value == Some(1.0);
        if kind == "link" {
            let aria = prop_text(el, UIA_AriaPropertiesPropertyId).unwrap_or_default().to_lowercase();
            selected |= aria.split(';').filter_map(|p| p.trim().strip_prefix("current=")).any(|v| !v.is_empty() && v != "false");
            if let (Some(url), Some(page)) = (a.value.as_deref().filter(|_| a.role == "AXLink"), self.page.as_deref()) {
                let (to, here) = (address_parts(url), address_parts(page));
                // Another site is another place altogether.
                if to.0 != here.0 {
                    return;
                }
                selected |= to == here;
            }
        }
        self.places.push(Place { el: el.clone(), label, kind, selected, web });
    }

    fn read(&mut self, hwnd: HWND) -> R<()> {
        self.window = rect_of(hwnd);
        let Ok(root) = (unsafe { self.ui.auto.ElementFromHandleBuildCache(hwnd, self.cache) }) else { return Ok(()) };
        self.walk(&El(root), Where::default())?;
        // Next to a page they belong to a browser or a mail, not to settings.
        if self.page.is_some() {
            self.places.retain(|p| p.web);
        }
        self.heading = -1;
        for (el, clip, depth) in std::mem::take(&mut self.later) {
            if self.cut {
                break;
            }
            self.walk(&el, Where { clip, depth, ..Default::default() })?;
        }
        Ok(())
    }

    fn inside(&mut self, kids: Vec<El>, role: &str, w: Where, label: Option<&str>) -> R<()> {
        let next = Where { parent: label.or(w.parent), depth: w.depth + 1, ..w };
        let long = matches!(role, "AXTable" | "AXOutline" | "AXList") && kids.len() > 250;
        for (i, k) in kids.into_iter().enumerate() {
            // The rest of a very long list comes after everything else in the window.
            if long && i >= 250 {
                self.later.push((k, w.clip, w.depth + 1));
            } else {
                self.walk(&k, next)?;
            }
        }
        Ok(())
    }

    fn walk(&mut self, el: &El, w: Where) -> R<()> {
        if w.depth >= 80 || self.cut {
            return Ok(());
        }
        if self.elements % 64 == 0 {
            self.job.check()?;
        }
        self.elements += 1;
        if self.elements > 60_000 || self.rows.len() >= self.limit || Instant::now() > self.end {
            self.cut = true;
            return Ok(());
        }
        let el = &el.0;
        let Some(a) = self.ui.read_attrs(el, false) else { return Ok(()) };
        if is_secure(&a) {
            self.secret = true;
            return Ok(());
        }
        if is_skip(&a.role) || a.role == "AXMenuBar" || unsafe { el.CachedControlType() }.is_ok_and(|t| t == UIA_TitleBarControlTypeId) {
            return Ok(());
        }
        // Words and pictures have nothing in them that a person would look for.
        let leaf = matches!(a.role.as_str(), "AXStaticText" | "AXImage") && label_of(&a).is_some();
        let kids = if leaf { Vec::new() } else { self.ui.children_with(el, self.cache) };
        let mut w = w;
        let mut shown = !unsafe { el.CachedIsOffscreen() }.is_ok_and(|o| o.as_bool());
        if let Some(f) = a.frame {
            if f.empty() {
                // Chromium gives what is scrolled away no size at all. In a native app it means hidden.
                if kids.is_empty() && !w.web {
                    return Ok(());
                }
                shown = false;
            } else {
                shown = shown && w.clip.is_none_or(|c| c.intersects(&f));
                if a.role == "AXWindow" || a.role == "AXDialog" {
                    w.clip = Some(w.clip.and_then(|c| c.intersection(&f)).unwrap_or(f));
                }
            }
        }
        if a.role == "AXWebArea" {
            if kids.is_empty() {
                self.empty_page = true;
            }
            if self.page.is_none() {
                self.page = Some(prop_text(el, UIA_ValueValuePropertyId).unwrap_or_default());
            }
        }
        let text_field = matches!(a.role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox");
        let empty = a.value.as_deref().unwrap_or("").is_empty();
        if text_field && !w.web && self.search.is_none() && empty && is_search(a.title.as_deref().unwrap_or(""), &bstr(unsafe { el.CachedAutomationId() }).unwrap_or_default()) {
            self.search = Some(el.clone());
        }
        self.typed |= w.web && !empty && (a.role == "AXTextArea" || a.role == "AXTextField" && a.focused);
        w.nav = self.leads(el, &a, &kids, w.web).or(w.nav);
        let here = w.web;
        w.web |= a.role == "AXWebArea";
        let own = label_of(&a);
        let label = own.as_deref();
        match a.role.as_str() {
            "AXStaticText" | "AXHeading" => {
                let level = matches!(prop(el, UIA_HeadingLevelPropertyId), Prop::Int(n) if n > HeadingLevel_None.0);
                match label {
                    Some(l) if Some(l) != w.parent || level => self.add(el, if level { "heading" } else { "text" }, l, shown, None),
                    Some(_) => {}
                    None if level => {
                        let start = self.rows.len();
                        self.inside(kids, &a.role, w, None)?;
                        self.join(start, el, "heading", shown, " ");
                    }
                    None => {}
                }
            }
            "AXImage" => {
                if let Some(l) = label.filter(|l| Some(*l) != w.parent) {
                    self.add(el, "image", l, shown, None);
                }
            }
            "AXTextArea" => {
                self.add(el, &short_role(&a), label.unwrap_or(""), shown, None);
                // An editor: each line of its text can be found. The text itself is never kept past this answer.
                let text: Vec<u16> = a.value.as_deref().unwrap_or("").encode_utf16().collect();
                if text.len() <= 120 && !text.contains(&10) && !text.contains(&13) {
                    return Ok(());
                }
                let (from, to) = self.ui.shown_part(el, text.len());
                let mut at = 0;
                for line in text.split(|c| *c == 10 || *c == 13) {
                    if self.rows.len() >= self.limit {
                        self.cut = true;
                        break;
                    }
                    self.add(el, "line", &String::from_utf16_lossy(line), shown && at < to && at + line.len() >= from, Some(at));
                    at += line.len() + 1;
                }
            }
            role => {
                if is_interactive(role) && role != "AXCell" {
                    let (start, kind) = (self.rows.len(), short_role(&a));
                    if let Some(l) = label.filter(|l| Some(*l) != w.parent) {
                        self.add(el, &kind, l, shown, None);
                    }
                    // A named button has nothing more inside that a person would look for.
                    let field = matches!(role, "AXTextField" | "AXComboBox");
                    if label.is_none() || role == "AXRow" || field {
                        self.inside(kids, role, w, label)?;
                    }
                    if role == "AXRow" {
                        self.join(start, el, &kind, shown, " · ");
                    } else if label.is_none() && !field {
                        self.join(start, el, &kind, shown, " ");
                    }
                    self.place(el, &a, w.nav, here, start);
                    return Ok(());
                }
                // A named group or list is a part of the window people ask for. The window and the page are not.
                if let Some(l) = label.filter(|l| Some(*l) != w.parent && !matches!(role, "AXWindow" | "AXDialog" | "AXWebArea") && !kids.is_empty()) {
                    let level = matches!(prop(el, UIA_HeadingLevelPropertyId), Prop::Int(n) if n > HeadingLevel_None.0);
                    self.add(el, if level { "heading" } else { "group" }, l, shown, None);
                }
                self.inside(kids, role, w, label)?;
            }
        }
        Ok(())
    }
}

fn poll(job: &Job, ms: u64, every: f64, mut done: impl FnMut() -> R<bool>) -> R<bool> {
    let end = Instant::now() + Duration::from_millis(ms);
    loop {
        if done()? {
            return Ok(true);
        }
        if Instant::now() >= end {
            return Ok(false);
        }
        job.sleep(every)?;
    }
}

fn frame_json(r: Rect) -> Value {
    json!([r.x, r.y, r.w, r.h])
}

impl Ui {
    fn wide_cache(&self) -> R<IUIAutomationCacheRequest> {
        let made = || unsafe {
            let c = self.cache.Clone()?;
            for p in [UIA_IsOffscreenPropertyId, UIA_LandmarkTypePropertyId, UIA_HeadingLevelPropertyId, UIA_AutomationIdPropertyId] {
                c.AddProperty(p)?;
            }
            windows::core::Result::Ok(c)
        };
        made().map_or_else(|_| say("This window cannot be read."), Ok)
    }

    fn survey<'a>(&'a self, hwnd: HWND, cache: &'a IUIAutomationCacheRequest, ms: u64, limit: usize, job: &'a Job) -> R<Outliner<'a>> {
        let mut o = Outliner { ui: self, cache, job, end: Instant::now() + Duration::from_millis(ms), limit, rows: Vec::new(), items: Vec::new(), places: Vec::new(), search: None, typed: false, secret: false, window: Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }, page: None, elements: 0, cut: false, empty_page: false, heading: -1, later: Vec::new() };
        o.read(hwnd)?;
        Ok(o)
    }

    pub fn outline(&self, req: &Value, job: &Job) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        let Some(hwnd) = front_window(app.pid) else { return say(format!("{} has no window.", app.name)) };
        let cache = self.wide_cache()?;
        let start = Instant::now();
        let ms = num(&req["ms"]).unwrap_or(2500.0).clamp(200.0, 5000.0) as u64;
        let limit = num(&req["limit"]).unwrap_or(20_000.0).clamp(1.0, 20_000.0) as usize;
        let left = || ms.saturating_sub(start.elapsed().as_millis() as u64);
        let mut o = self.survey(hwnd, &cache, ms, limit, job)?;
        // A page that was asked for its text a moment ago is still empty: most fill within a second.
        while (o.empty_page || o.rows.is_empty()) && left() > 100 {
            job.sleep(60.0)?;
            o = self.survey(hwnd, &cache, left().max(100), limit, job)?;
        }
        let mut rows: Vec<Value> = o.rows.iter().map(|r| json!([r.kind, r.text, r.heading, i32::from(r.shown)])).collect();
        if req["menus"].as_bool() == Some(true) {
            rows.extend(menu_commands(hwnd).iter().filter(|(p, _)| p.len() > 1 && !matches!(p[0].as_str(), "Window" | "History" | "Bookmarks")).map(|(p, _)| json!(["menu", p.join(" > "), -1, 0])));
        }
        let mut maps = self.maps.borrow_mut();
        maps.stamp += 1;
        let stamp = maps.stamp;
        let mut out = json!({"app": app_info(&app), "window": title_of(hwnd), "stamp": stamp, "rows": rows, "elements": o.elements, "cut": o.cut, "ms": start.elapsed().as_millis() as u64,
            "places": o.places.iter().map(|p| json!({"label": p.label, "kind": p.kind, "selected": p.selected})).collect::<Vec<_>>()});
        for (key, yes) in [("typed", o.typed), ("secret", o.secret), ("search", o.search.is_some())] {
            if yes {
                out[key] = json!(true);
            }
        }
        if let Some(v) = exe_path(app.pid).and_then(|p| file_string(&p, "FileVersion")) {
            out["version"] = json!(clip(&v, 60));
        }
        maps.last.insert(app.pid, Rc::new(Outline { stamp, items: o.items, places: o.places, search: o.search }));
        Ok(out)
    }

    /// What the front window says right now, in short, and which section it calls open.
    fn glimpse(&self, pid: u32, cache: &IUIAutomationCacheRequest, job: &Job) -> R<(String, String)> {
        let Some(hwnd) = front_window(pid) else { return Ok(Default::default()) };
        let o = self.survey(hwnd, cache, 200, 300, job)?;
        let text = if o.empty_page { String::new() } else { o.rows.iter().map(|r| format!("\n{} {}", r.kind, r.text)).collect() };
        Ok((text, title_of(hwnd) + o.places.iter().find(|p| p.selected).map_or("", |p| &p.label)))
    }

    /// Do something that shows another part, then wait until that part is there and stands still. A sidebar marks the
    /// new section before its content comes, so it is the content that counts.
    fn turn(&self, pid: u32, job: &Job, wait: u64, act: impl FnOnce() -> R<bool>) -> R<bool> {
        let cache = self.wide_cache()?;
        let before = self.glimpse(pid, &cache, job)?;
        if !act()? {
            return Ok(false);
        }
        let mut last = before.clone();
        let mut marked: Option<Instant> = None;
        let came = poll(job, wait, 25.0, || {
            last = self.glimpse(pid, &cache, job)?;
            if last.1 != before.1 && marked.is_none() {
                marked = Some(Instant::now());
            }
            Ok(last.0 != before.0 && !last.0.is_empty() || marked.is_some_and(|m| m.elapsed() > Duration::from_millis(450)))
        })?;
        if !came && marked.is_none() {
            return Ok(false);
        }
        poll(job, 900, 40.0, || {
            let now = self.glimpse(pid, &cache, job)?;
            let still = now == last && !now.0.is_empty();
            last = now;
            Ok(still)
        })?;
        Ok(true)
    }

    fn last_outline(&self, pid: u32, stamp: &Value) -> R<Rc<Outline>> {
        self.maps.borrow().last.get(&pid).filter(|o| num(stamp) == Some(o.stamp as f64)).cloned().map_or_else(|| say("The window was read again since. Find it again."), Ok)
    }

    /// Open a place of the last outline. Only what that outline called a place can be opened here.
    pub fn go(&self, req: &Value, job: &Job) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        let last = self.last_outline(app.pid, &req["stamp"])?;
        let Some(place) = num(&req["place"]).and_then(|n| last.places.get(n as usize)) else { return say("The window was read again since. Find it again.") };
        let (start, window) = (Instant::now(), front_window(app.pid));
        hands::wait(job)?;
        let moved = self.turn(app.pid, job, 900, || Ok(self.fresh(&place.el).is_some_and(|(c, a)| self.click_by_ui(&c, &a, "click"))))?;
        let now = front_window(app.pid);
        let asks = now != window && now.is_some_and(|h| class_of(h) == "#32770" || self.is_dialog(h));
        Ok(json!({"moved": moved, "asks": asks, "ms": start.elapsed().as_millis() as u64}))
    }

    fn is_dialog(&self, hwnd: HWND) -> bool {
        unsafe { self.auto.ElementFromHandleBuildCache(hwnd, &self.cache) }.ok().and_then(|e| self.read_attrs(&e, false)).is_some_and(|a| a.role == "AXDialog")
    }

    /// The app's own settings, through its menu or its Settings button. `close` takes away only a window opened here.
    pub fn app_settings(&self, req: &Value, job: &Job) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        if req["close"].as_bool() == Some(true) {
            let Some(h) = self.maps.borrow_mut().settings.remove(&app.pid) else { return Ok(json!({"closed": false})) };
            let hwnd = HWND(h as *mut core::ffi::c_void);
            return Ok(json!({"closed": owner_of(hwnd) == app.pid && unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) }.is_ok()}));
        }
        let Some(before) = front_window(app.pid) else { return Ok(json!({"opened": false})) };
        let windows = || windows_of(app.pid).iter().map(|w| w.hwnd.0 as isize).chain(front_window(app.pid).map(|h| h.0 as isize)).collect::<HashSet<_>>();
        let had = windows();
        hands::wait(job)?;
        let command = menu_commands(before).into_iter().find(|(p, _)| p.last().is_some_and(|n| opens_settings(n)));
        let opened = self.turn(app.pid, job, 1500, || {
            if let Some((_, id)) = command {
                return Ok(unsafe { PostMessageW(Some(before), WM_COMMAND, WPARAM(id as usize), LPARAM(0)) }.is_ok());
            }
            let cache = self.wide_cache()?;
            let o = self.survey(before, &cache, 1500, 5000, job)?;
            let hit = o.rows.iter().zip(&o.items).find(|(r, _)| matches!(r.kind.as_str(), "button" | "menuitem" | "menubutton" | "row" | "tab") && opens_settings(&r.text));
            Ok(hit.and_then(|(_, i)| self.fresh(&i.el)).is_some_and(|(c, a)| a.enabled && self.click_by_ui(&c, &a, "click")))
        })?;
        if let Some(now) = front_window(app.pid).filter(|h| opened && !had.contains(&(h.0 as isize))) {
            self.maps.borrow_mut().settings.insert(app.pid, now.0 as isize);
        }
        Ok(json!({"opened": opened}))
    }

    /// Words into the app's own search field, the one the last outline had. No words: the field is emptied again.
    pub fn app_search(&self, req: &Value, job: &Job) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        let text = req["text"].as_str().unwrap_or("");
        let field = if text.is_empty() { self.maps.borrow_mut().searched.remove(&app.pid) } else { self.maps.borrow().last.get(&app.pid).and_then(|o| o.search.clone()) };
        let Some((el, a)) = field.and_then(|f| self.fresh(&f)) else { return say("The search field is gone.") };
        self.refuse_secure(Some(&a))?;
        hands::wait(job)?;
        if !text.is_empty() {
            self.maps.borrow_mut().searched.insert(app.pid, el.clone());
        }
        let changed = self.turn(app.pid, job, 1200, || {
            let set = unsafe { el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.SetValue(&BSTR::from(text))) };
            Ok(set.is_ok())
        })?;
        Ok(json!({"changed": changed}))
    }

    pub fn open_panel(&self, req: &Value, job: &Job) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        let link = req["link"].as_str().unwrap_or("");
        if app.bundle_id != "systemsettings" || !is_settings_link(link) {
            return say("That is no part of Windows Settings.");
        }
        Ok(json!({"moved": self.turn(app.pid, job, 1500, || Ok(shell_open(link)))?}))
    }

    /// Bring an element into view. Returns how, or None when it would not come.
    fn bring_into_view(&self, item: &Item, job: &Job) -> R<Option<&'static str>> {
        let (el, line) = (&item.el, item.line);
        let window = {
            let mut top = el.clone();
            let mut seen = None;
            for _ in 0..80 {
                if let Some(h) = unsafe { top.CurrentNativeWindowHandle() }.ok().filter(|h| !h.is_invalid()) {
                    seen = Some(rect_of(unsafe { GetAncestor(h, GA_ROOT) }));
                    break;
                }
                let Ok(up) = (unsafe { self.parents.GetParentElement(&top) }) else { break };
                top = up;
            }
            seen
        };
        let there = |ms: u64| {
            poll(job, ms, 10.0, || {
                let Some(f) = self.bounds(item) else { return Ok(false) };
                let own = line.is_none() || self.fresh(el).and_then(|(_, a)| a.frame).is_some_and(|all| all.holds(f.middle()));
                let off = line.is_none() && unsafe { el.CurrentIsOffscreen() }.is_ok_and(|o| o.as_bool());
                Ok(own && !off && window.is_none_or(|w| w.holds(f.middle())))
            })
        };
        if there(0)? {
            return Ok(Some("there"));
        }
        if let Some(at) = line {
            if let Some(hwnd) = text::classic_box(el) {
                let to = ask_box(hwnd, EM_LINEFROMCHAR, at, 0).unwrap_or(0) as isize;
                let now = ask_box(hwnd, text::EM_GETFIRSTVISIBLELINE, 0, 0).unwrap_or(0) as isize;
                // Back to the left edge first: a long line may have moved the view sideways.
                ask_box(hwnd, EM_LINESCROLL, (-30_000isize) as usize, to - now - 2);
            } else if let Some(r) = self.range_at(el, at) {
                let _ = unsafe { r.ScrollIntoView(true) };
            }
            return Ok(there(300)?.then_some("text"));
        }
        // A cell's text often has no scroll action of its own, its row has.
        let mut around = vec![el.clone()];
        while around.len() < 40 {
            let Ok(up) = (unsafe { self.parents.GetParentElement(&around[around.len() - 1]) }) else { break };
            around.push(up);
        }
        for e in around.iter().take(5) {
            if let Ok(p) = unsafe { e.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId) } {
                if unsafe { p.ScrollIntoView() }.is_ok() && there(250)? {
                    return Ok(Some("action"));
                }
            }
        }
        for e in around.iter().skip(1) {
            let Ok(p) = (unsafe { e.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId) }) else { continue };
            let Some(view) = self.fresh(e).and_then(|(_, a)| a.frame).filter(|f| !f.empty()) else { continue };
            if !unsafe { p.CurrentVerticallyScrollable() }.is_ok_and(|v| v.as_bool()) {
                continue;
            }
            // How long the content is comes from how far the element moved.
            let off = || self.bounds(item).map(|f| f.middle().1 - view.middle().1);
            let at = || unsafe { p.CurrentVerticalScrollPercent() }.unwrap_or(0.0);
            let mut room: Option<f64> = None;
            for _ in 0..4 {
                let (Some(away), now) = (off(), at()) else { break };
                if away.abs() <= view.h * 0.4 {
                    break;
                }
                let to = (now + room.map_or(if away > 0.0 { 10.0 } else { -10.0 }, |r| away / r)).clamp(0.0, 100.0);
                if (to - now).abs() < 0.01 || unsafe { p.SetScrollPercent(UIA_ScrollPatternNoScroll, to) }.is_err() {
                    break;
                }
                poll(job, 150, 10.0, || Ok(off() != Some(away)))?;
                let (Some(left), moved) = (off(), at()) else { break };
                if (moved - now).abs() < 0.01 || (away - left).abs() < 0.5 {
                    break;
                }
                room = Some((away - left) / (moved - now));
            }
            if there(80)? {
                return Ok(Some("bar"));
            }
        }
        Ok(None)
    }

    fn bounds(&self, item: &Item) -> Option<Rect> {
        match item.line {
            Some(at) => self.letter_rect(&item.el, at),
            None => self.fresh(&item.el).and_then(|(_, a)| a.frame).filter(|f| !f.empty()),
        }
    }

    pub fn reveal(&self, req: &Value, job: &Job) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        let last = self.last_outline(app.pid, &req["stamp"])?;
        let Some(item) = num(&req["n"]).and_then(|n| last.items.get(n as usize)) else { return say("The window was read again since. Find it again.") };
        if self.cached(&item.el).is_none() {
            return say("It is gone from the window. Find it again.");
        }
        let start = Instant::now();
        let how = self.bring_into_view(item, job)?;
        let mut out = json!({"shown": how.is_some(), "id": self.id_for(&item.el, app.pid), "ms": start.elapsed().as_millis() as u64});
        if let Some(how) = how {
            out["how"] = json!(how);
        }
        if let Some(f) = self.bounds(item) {
            out["frame"] = frame_json(f);
        }
        Ok(out)
    }
}

/// Every page of Windows Settings by its link. Nothing is opened.
pub fn panels() -> Value {
    json!({"panels": PAGES.iter().map(|(page, name, on)| json!({"id": link_of(page), "name": name, "rows": on.iter().map(|t| json!([t, ""])).collect::<Vec<_>>()})).collect::<Vec<_>>()})
}
