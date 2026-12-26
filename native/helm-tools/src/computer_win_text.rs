//! Never type over the wrong text (the Mac's place.swift): what an app says about the text the keys would go into, what
//! stands at a spot somebody picked from a picture, and what was really written. The decisions are in computer_text.rs.

use super::*;
use crate::computer_text::{arriving, as_sent, blank, corrected, in_the_way, on_row, written, Before, TextSpot};
use crate::win_rules::line_around;
use windows::Win32::Graphics::Gdi::ClientToScreen;

pub const EM_GETSEL: u32 = 0x00B0;
const EM_LINEINDEX: u32 = 0x00BB;
pub const EM_GETFIRSTVISIBLELINE: u32 = 0x00CE;
const EM_POSFROMCHAR: u32 = 0x00D6;
const EM_CHARFROMPOINT: u32 = 0x00D7;

const TEXTS: [&str; 3] = ["AXTextArea", "AXTextField", "AXComboBox"];
/// These say nothing about a spot in them.
const NAMELESS: [&str; 7] = ["", "AXWindow", "AXDialog", "AXWebArea", "AXCanvas", "AXImage", "AXList"];
/// A longer text is not read whole for one line of it.
const TEXT_MOST: usize = 200_000;

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

pub fn words_of(r: &IUIAutomationTextRange, most: i32) -> String {
    unsafe { r.GetText(most) }.map(|t| t.to_string()).unwrap_or_default()
}

pub fn text_pattern(el: &IUIAutomationElement) -> Option<IUIAutomationTextPattern> {
    unsafe { el.GetCurrentPatternAs(UIA_TextPatternId) }.ok()
}

/// The standard text box itself, which answers messages where UI Automation is unsure.
pub fn classic_box(el: &IUIAutomationElement) -> Option<HWND> {
    unsafe { el.CurrentNativeWindowHandle() }.ok().filter(|h| !h.is_invalid() && is_classic_box(&class_of(*h)))
}

/// All of a classic box's words.
pub fn box_text(hwnd: HWND) -> Option<Vec<u16>> {
    let length = ask_box(hwnd, WM_GETTEXTLENGTH, 0, 0).filter(|n| *n <= 4_000_000)?;
    let mut text = vec![0u16; length + 1];
    let got = ask_box(hwnd, WM_GETTEXT, text.len(), text.as_mut_ptr() as isize)?;
    text.truncate(got.min(length));
    Some(text)
}

pub fn box_selection(hwnd: HWND) -> Option<(usize, usize)> {
    let (mut from, mut to) = (0u32, 0u32);
    ask_box(hwnd, EM_GETSEL, &mut from as *mut u32 as usize, &mut to as *mut u32 as isize).map(|_| (from as usize, to as usize))
}

/// How many units of `all` stand before the start of `r`.
fn offset(all: &IUIAutomationTextRange, r: &IUIAutomationTextRange) -> Option<usize> {
    unsafe {
        let head = all.Clone().ok()?;
        head.MoveEndpointByRange(TextPatternRangeEndpoint_End, r, TextPatternRangeEndpoint_Start).ok()?;
        Some(units(&words_of(&head, -1)).len())
    }
}

/// One letter on screen. Edge and Chrome give the end of the line above as well for the first letter of a line: the last
/// place is the letter's own.
fn letter_box(r: &IUIAutomationTextRange) -> Option<Rect> {
    unsafe {
        let sa = r.GetBoundingRectangles().ok()?;
        if sa.is_null() {
            return None;
        }
        let n = SafeArrayGetUBound(sa, 1).unwrap_or(-1) + 1;
        let mut data: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut out = None;
        if n >= 4 && SafeArrayAccessData(sa, &mut data).is_ok() {
            let (v, s) = (&std::slice::from_raw_parts(data as *const f64, n as usize)[(n as usize / 4 - 1) * 4..], scale());
            out = (v[3] > 0.0).then(|| Rect { x: v[0] / s, y: v[1] / s, w: v[2] / s, h: v[3] / s });
            let _ = SafeArrayUnaccessData(sa);
        }
        let _ = SafeArrayDestroy(sa);
        out
    }
}

/// A text as it is right now: never one that hides its letters.
pub struct Writing {
    pub el: IUIAutomationElement,
    pub text: Vec<u16>,
    pub selection: (usize, usize),
    pub one_line: bool,
    /// Where this text begins in all that its app gives as the text of the field.
    from: usize,
    /// Only the part around the caret, or not sure where in the text the caret is.
    part: bool,
}

impl Writing {
    pub fn selected(&self) -> String {
        self.text.get(self.selection.0..self.selection.1).map(String::from_utf16_lossy).unwrap_or_default()
    }

    pub fn line(&self) -> String {
        if self.one_line { String::from_utf16_lossy(&self.text) } else { line_at(&self.text, self.selection.0) }
    }
}

/// Where the text of one field is in what its app calls the whole text: a page may give all of its words for any field.
/// The place with the caret in it, else the only one there is.
fn field_in(all: &[u16], (from, to): (usize, usize), value: &str) -> Option<(usize, usize)> {
    spellings(value).iter().map(|s| units(s)).find_map(|v| {
        let is = |at: &usize| all.get(*at..at + v.len()) == Some(&v[..]);
        let near = (from.saturating_sub(v.len())..=from).filter(|at| at + v.len() >= to).find(is);
        let only = || {
            let mut hits = (0..(all.len() + 1).saturating_sub(v.len())).filter(is);
            hits.next().filter(|_| hits.next().is_none())
        };
        near.or_else(only).map(|at| (at, at + v.len()))
    })
}

/// A thing at a point, as it was when it was looked at.
#[derive(Clone)]
pub struct Standing {
    pub at: (f64, f64),
    pub pid: u32,
    el: IUIAutomationElement,
    role: String,
    name: Option<String>,
    frame: Rect,
    /// In a text of many lines: the spot, and where its letter was.
    spot: Option<(TextSpot, (f64, f64))>,
    /// A tall text that cannot say where its letters are: the nearest thing written in it stands for the spot.
    near: Option<(IUIAutomationElement, Rect)>,
}

/// The last click on a spot from a picture, until something else decides where the keys go.
#[derive(Clone)]
pub struct Picked {
    pub p: (f64, f64),
    pub pid: u32,
    pub place: Option<Standing>,
    pub seen: Option<i64>,
    pub right: bool,
    pub count: usize,
    pub real: bool,
}

/// What was typed where, for the last look when a batch is over.
pub struct Written {
    el: IUIAutomationElement,
    before: Vec<u16>,
    text: String,
}

#[derive(Default)]
pub struct Batch {
    number: usize,
    stood: HashMap<String, Standing>,
}

fn key((x, y): (f64, f64)) -> String {
    format!("{x},{y}")
}

fn spot_of(a: &Value) -> Option<(f64, f64)> {
    num(&a["x"]).zip(num(&a["y"]))
}

fn there(code: &'static str, words: String) -> Fail {
    Fail::There(code, words)
}

impl Ui {
    fn same(&self, a: &IUIAutomationElement, b: &IUIAutomationElement) -> bool {
        unsafe { self.auto.CompareElements(a, b) }.is_ok_and(|s| s.as_bool())
    }

    /// A thing and what it is in, a few steps up.
    fn line_of(&self, el: &IUIAutomationElement) -> Vec<IUIAutomationElement> {
        let mut out = vec![el.clone()];
        while out.len() < 4 {
            let Ok(up) = (unsafe { self.parents.GetParentElement(&out[out.len() - 1]) }) else { break };
            out.push(up);
        }
        out
    }

    pub fn writing(&self, el: &IUIAutomationElement) -> Option<Writing> {
        let (c, a) = self.fresh(el)?;
        if is_secure(&a) {
            return None;
        }
        let value = unsafe { c.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }.ok();
        // Rich text in a page is a plain group that can be written in.
        let rich = a.role == "AXGroup" && value.as_ref().is_some_and(|v| unsafe { v.CurrentIsReadOnly() }.is_ok_and(|r| !r.as_bool()));
        if !TEXTS.contains(&a.role.as_str()) && !rich {
            return None;
        }
        let one_line = !rich && a.role != "AXTextArea";
        let placed = |text: Vec<u16>, selection: (usize, usize), from: usize, part: bool| {
            (selection.0 <= selection.1 && selection.1 <= text.len()).then(|| Writing { el: c.clone(), text, selection, one_line, from, part })
        };
        let made = |text, selection, part| placed(text, selection, 0, part);
        if let Some(hwnd) = classic_box(&c) {
            return made(box_text(hwnd)?, box_selection(hwnd)?, false);
        }
        let pattern = text_pattern(&c)?;
        unsafe {
            let all = pattern.DocumentRange().ok()?;
            let chosen = pattern.GetSelection().and_then(|s| s.GetElement(0)).ok()?;
            let text = units(&words_of(&all, TEXT_MOST as i32 + 1));
            if text.len() > TEXT_MOST {
                let line = chosen.Clone().ok()?;
                line.ExpandToEnclosingUnit(TextUnit_Paragraph).ok()?;
                let picked = units(&words_of(&chosen, 5000));
                let (line, from) = (units(&words_of(&line, 5000)), offset(&line, &chosen).unwrap_or(0));
                return if picked.is_empty() { made(line, (from, from), true) } else { made(picked.clone(), (0, picked.len()), true) };
            }
            let from = offset(&all, &chosen)?;
            let selection = (from, from + units(&words_of(&chosen, -1)).len());
            let Some(value) = value.and_then(|v| v.CurrentValue().ok()).map(|v| v.to_string()) else { return made(text, selection, false) };
            let bare = |s: &str| s.replace('\r', "").trim_end_matches('\n').to_string();
            // An empty box: some give their grey hint as the text.
            if value.is_empty() {
                let hint = plain(&String::from_utf16_lossy(&text));
                let known = [&a.title, &a.help].into_iter().flatten().any(|h| plain(h).contains(&hint));
                return if hint.is_empty() || known || one_line { made(Vec::new(), (0, 0), false) } else { made(text, selection, false) };
            }
            if bare(&value) == bare(&String::from_utf16_lossy(&text)) {
                return made(text, selection, false);
            }
            if let Some((a, b)) = field_in(&text, selection, &value) {
                // Without the keyboard the field has no caret of its own.
                let inside = selection.0 >= a && selection.1 <= b;
                return placed(text[a..b].to_vec(), if inside { (selection.0 - a, selection.1 - a) } else { (0, 0) }, a, false);
            }
            // The two disagree about line ends or hidden signs. For one line it does not matter where the caret is.
            if one_line {
                let (value, picked) = (units(&value), text.get(selection.0..selection.1).unwrap_or(&[]));
                let at = if picked.is_empty() { None } else { value.windows(picked.len()).position(|w| w == picked) };
                let selection = at.map_or((value.len(), value.len()), |at| (at, at + picked.len()));
                return made(value, selection, true);
            }
            made(text, selection, true)
        }
    }

    /// Where a field's own text begins in what its app gives as the text.
    fn begins(&self, el: &IUIAutomationElement) -> usize {
        self.writing(el).map_or(0, |w| w.from)
    }

    /// Where the part of a long text that is on screen begins.
    pub fn first_shown(&self, el: &IUIAutomationElement) -> usize {
        if let Some(hwnd) = classic_box(el) {
            return ask_box(hwnd, EM_GETFIRSTVISIBLELINE, 0, 0).and_then(|line| ask_box(hwnd, EM_LINEINDEX, line, 0)).unwrap_or(0);
        }
        let seen = || {
            let text = text_pattern(el)?;
            let first = unsafe { text.GetVisibleRanges().and_then(|r| r.GetElement(0)) }.ok()?;
            Some(offset(&unsafe { text.DocumentRange() }.ok()?, &first)?.saturating_sub(self.begins(el)))
        };
        seen().unwrap_or(0)
    }

    /// From where to where a long text is on screen.
    pub fn shown_part(&self, el: &IUIAutomationElement, length: usize) -> (usize, usize) {
        let to = if let Some(hwnd) = classic_box(el) {
            let mut r = RECT::default();
            let _ = unsafe { GetClientRect(hwnd, &mut r) };
            let last = ask_box(hwnd, EM_CHARFROMPOINT, 0, long_pair(r.right - 1, r.bottom - 1)).map(|hit| hit >> 16 & 0xFFFF);
            last.and_then(|line| ask_box(hwnd, EM_LINEINDEX, line + 1, 0)).filter(|i| *i <= length)
        } else {
            let end = || unsafe {
                let text = text_pattern(el)?;
                let all = text.GetVisibleRanges().ok()?;
                let last = all.GetElement(all.Length().ok()? - 1).ok()?;
                last.MoveEndpointByRange(TextPatternRangeEndpoint_Start, &last, TextPatternRangeEndpoint_End).ok()?;
                Some(offset(&text.DocumentRange().ok()?, &last)?.saturating_sub(self.begins(el)))
            };
            end()
        };
        (self.first_shown(el), to.unwrap_or(length))
    }

    /// The letter of a text at a point.
    fn letter_at(&self, el: &IUIAutomationElement, p: (f64, f64)) -> Option<(TextSpot, (f64, f64))> {
        if let Some(hwnd) = classic_box(el) {
            let mut at = to_screen(p.0, p.1);
            let _ = unsafe { ScreenToClient(hwnd, &mut at) };
            let hit = ask_box(hwnd, EM_CHARFROMPOINT, 0, long_pair(at.x, at.y))?;
            // Only the low half of the number fits in the answer: the line says the rest.
            let line = ask_box(hwnd, EM_LINEINDEX, hit >> 16 & 0xFFFF, 0).filter(|l| *l <= 4_000_000).unwrap_or(0);
            let index = line + ((hit & 0xFFFF).wrapping_sub(line) & 0xFFFF);
            let spot = TextSpot::new(&box_text(hwnd)?, index);
            let frame = self.letter_frame(el, spot.index)?;
            return Some((spot, frame));
        }
        let text = text_pattern(el)?;
        unsafe {
            let hit = text.RangeFromPoint(to_screen(p.0, p.1)).ok()?;
            let all = text.DocumentRange().ok()?;
            let now = self.writing(el).filter(|w| !w.part)?;
            let hit = offset(&all, &hit)?.checked_sub(now.from)?;
            // Edge answers a point on an empty line with another place in the text. Then the letters' own places decide.
            let spot = TextSpot::new(&now.text, on_row(now.text.len(), hit, p.1, |i| self.letter_rect(el, i)));
            let frame = self.letter_frame(el, spot.index)?;
            Some((spot, frame))
        }
    }

    /// The one letter at a place in the text.
    pub fn range_at(&self, el: &IUIAutomationElement, index: usize) -> Option<IUIAutomationTextRange> {
        let index = index + self.begins(el);
        unsafe {
            let all = text_pattern(el)?.DocumentRange().ok()?;
            let r = all.Clone().ok()?;
            r.MoveEndpointByRange(TextPatternRangeEndpoint_End, &all, TextPatternRangeEndpoint_Start).ok()?;
            // An app may count a line end or an emoji as one letter: correct by what really stands before it.
            for _ in 0..4 {
                let off = index as i64 - offset(&all, &r)? as i64;
                if off == 0 || r.Move(TextUnit_Character, off as i32).unwrap_or(0) == 0 {
                    break;
                }
            }
            if offset(&all, &r)? != index {
                return None;
            }
            r.ExpandToEnclosingUnit(TextUnit_Character).ok()?;
            Some(r)
        }
    }

    /// Where a letter of the text is on screen now. A line's end has no letter: the one before it counts.
    pub fn letter_rect(&self, el: &IUIAutomationElement, index: usize) -> Option<Rect> {
        if let Some(hwnd) = classic_box(el) {
            let pos = [index, index.saturating_sub(1)].into_iter().find_map(|i| ask_box(hwnd, EM_POSFROMCHAR, i, 0).filter(|p| *p as u32 != u32::MAX))?;
            let mut at = POINT { x: i32::from(pos as u16 as i16), y: i32::from((pos >> 16) as u16 as i16) };
            let _ = unsafe { ClientToScreen(hwnd, &mut at) };
            // It says where a letter begins, not how big it is.
            return Some(Rect { x: f64::from(at.x) / scale(), y: f64::from(at.y) / scale(), w: 8.0, h: 14.0 });
        }
        if let Some(r) = self.range_at(el, index).and_then(|r| letter_box(&r)) {
            return Some(r);
        }
        // The letter behind it on the same line says where it is better than a line end before it.
        let next = self.range_at(el, index + 1).filter(|_| self.writing(el).is_some_and(|w| w.text.get(index..index + 2).is_some_and(|t| !t.iter().any(|c| matches!(c, 10 | 13)))));
        if let Some(r) = next.and_then(|r| letter_box(&r)) {
            return Some(Rect { x: r.x - r.w, ..r });
        }
        letter_box(&self.range_at(el, index.checked_sub(1)?)?)
    }

    fn letter_frame(&self, el: &IUIAutomationElement, index: usize) -> Option<(f64, f64)> {
        self.letter_rect(el, index).map(|r| (r.x, r.y))
    }

    pub fn standing(&self, p: (f64, f64), pid: u32) -> Option<Standing> {
        let mut el = unsafe { self.auto.ElementFromPointBuildCache(to_screen(p.0, p.1), &self.cache) }.ok()?;
        let mut a = self.read_attrs(&el, true)?;
        // The words of a field belong to the field.
        if matches!(a.role.as_str(), "AXStaticText" | "AXGroup") {
            if let Some((e, x)) = self.line_of(&el).iter().skip(1).filter_map(|e| self.fresh(e)).find(|(_, x)| TEXTS.contains(&x.role.as_str())) {
                (el, a) = (e, x);
            }
        }
        let frame = a.frame.filter(|f| !f.empty())?;
        // A big box without a name says nothing about a spot in it.
        if NAMELESS.contains(&a.role.as_str()) || a.role == "AXGroup" && label_of(&a).is_none() && frame.h > 80.0 {
            return None;
        }
        let field = TEXTS.contains(&a.role.as_str());
        let spot = if a.role == "AXTextArea" && !is_secure(&a) { self.letter_at(&el, p) } else { None };
        let mut near = None;
        if a.role == "AXTextArea" && spot.is_none() && frame.h > 80.0 {
            let frames = self.children(&el).into_iter().take(200).filter_map(|c| self.read_attrs(&c.0, false).and_then(|x| x.frame).map(|f| (c.0, f)));
            near = Some(frames.min_by(|x, y| (x.1.middle().1 - p.1).abs().total_cmp(&(y.1.middle().1 - p.1).abs()))?);
        }
        Some(Standing { at: p, pid, el, role: a.role.clone(), name: if field { None } else { label_of(&a) }, frame, spot, near })
    }

    /// Where the same thing is now.
    fn again(&self, was: &Standing) -> R<Standing> {
        let gone = || Fail::Say("PLACE_MOVED".into());
        let frame_now = |el: &IUIAutomationElement| self.fresh(el).and_then(|(_, a)| a.frame).filter(|f| !f.empty());
        let mut to = was.at;
        if let Some((spot, letter)) = &was.spot {
            let now = self.writing(&was.el).ok_or_else(gone)?;
            let f = spot.find(&now.text).and_then(|i| self.letter_frame(&was.el, i)).ok_or_else(gone)?;
            to = (to.0 + f.0 - letter.0, to.1 + f.1 - letter.1);
        } else {
            let (el, old) = was.near.as_ref().map_or((&was.el, was.frame), |(e, f)| (e, *f));
            match frame_now(el) {
                Some(f) => to = (to.0 + f.x - old.x, to.1 + f.y - old.y),
                // Drawn anew by the page. The same kind of thing with the same name on the same spot is the same.
                None => return self.standing(was.at, was.pid).filter(|n| n.role == was.role && n.name == was.name && n.frame == was.frame).ok_or_else(gone),
            }
        }
        if (to.0 - was.at.0).abs() < 1.0 && (to.1 - was.at.1).abs() < 1.0 {
            // It did not move. What lies on top of it now (a menu, a list) was opened by the step before.
            return Ok(self.standing(was.at, was.pid).unwrap_or_else(|| was.clone()));
        }
        if !windows_of(was.pid).iter().any(|w| rect_of(w.hwnd).holds(to)) {
            return Err(gone());
        }
        let same_size = |f: &Rect| (f.w - was.frame.w).abs() < 1.0 && (f.h - was.frame.h).abs() < 1.0;
        self.standing(to, was.pid).filter(|n| n.role == was.role && n.name == was.name && (self.same(&n.el, &was.el) || same_size(&n.frame))).ok_or_else(gone)
    }

    /// What stands at every spot of a batch, before its first step changes anything. Helm runs one batch in several
    /// calls, so it names the spots first and then the batch with each call.
    pub fn remember(&self, points: &[Value]) -> usize {
        let mut stood = HashMap::new();
        for p in points.iter().take(30).filter_map(spot_of) {
            if let Some(place) = process_at(p.0, p.1).and_then(|pid| self.standing(p, pid)) {
                stood.insert(key(p), place);
            }
        }
        let mut batch = self.batch.borrow_mut();
        *batch = Batch { number: batch.number + 1, stood };
        batch.number
    }

    pub fn know_places(&self, list: &[Value], number: Option<f64>) {
        let aimed: Vec<Value> = list.iter().filter(|a| a["id"].is_null() && matches!(a["do"].as_str(), Some("click" | "double_click" | "right_click")) && spot_of(a).is_some()).cloned().collect();
        if !aimed.is_empty() && number != Some(self.batch.borrow().number as f64) {
            self.remember(&aimed);
        }
    }

    /// The place for a click at a spot: where the thing that stood there when the batch began is now.
    pub fn place_for(&self, p: (f64, f64), pid: Option<u32>) -> R<Option<Standing>> {
        let was = self.batch.borrow().stood.get(&key(p)).cloned();
        match was {
            Some(w) if Some(w.pid) == pid => self.again(&w).map(Some),
            // Another app lies there by now (the step before opened it): its own things count.
            Some(_) => Ok(pid.and_then(|pid| self.standing(p, pid))),
            None => Ok(None),
        }
    }

    /// Is the keyboard where the click put it?
    fn landed(&self, el: Option<&IUIAutomationElement>) -> bool {
        let picked = self.picked.borrow();
        let Some(place) = picked.as_ref().and_then(|p| p.place.as_ref()).filter(|p| TEXTS.contains(&p.role.as_str())) else { return true };
        let Some(el) = el else { return false };
        if !self.same(el, &place.el) && !self.line_of(&place.el).iter().any(|e| self.same(e, el)) && !self.line_of(el).iter().any(|e| self.same(e, &place.el)) {
            return false;
        }
        let Some((spot, _)) = &place.spot else { return true };
        let Some(now) = self.writing(el).filter(|w| !w.part && w.selection.0 == w.selection.1) else { return true };
        spot.find(&now.text).is_some_and(|i| line_around(&now.text, i) == line_around(&now.text, now.selection.0))
    }

    /// Asked right before a key that writes or deletes. Returns the text it goes into, when the app shows it.
    pub fn before_writing(&self, replaces: Option<&str>, after: Option<&str>, typing: bool, job: &Job) -> R<Option<Writing>> {
        let field = || self.focused_element().map(|(el, _)| el);
        let mut el = field();
        let placed = self.picked.borrow().clone().filter(|p| p.place.is_some());
        if let Some(was) = placed {
            // The app may take a moment to put the keyboard there. A page that moved under the click gets one more.
            for round in 0..2 {
                let end = Instant::now() + Duration::from_millis(120);
                while !self.landed(el.as_ref()) && Instant::now() < end {
                    job.sleep(10.0)?;
                    el = field();
                }
                if self.landed(el.as_ref()) {
                    break;
                }
                if round == 1 {
                    return say("PLACE_MOVED");
                }
                let now = self.again(was.place.as_ref().expect("a place"))?;
                let at = now.at;
                if let Some(p) = self.picked.borrow_mut().as_mut() {
                    p.place = Some(now);
                }
                self.deliver_click(at.0, at.1, Some(was.pid), was.right, was.count, was.real, job)?;
            }
        }
        // A double click chooses a word a moment later. Looked at too early, that word would seem free to go.
        if self.picked.borrow().as_ref().is_some_and(|p| p.count > 1) {
            let end = Instant::now() + Duration::from_millis(150);
            while Instant::now() < end && el.as_ref().and_then(|e| self.writing(e)).is_some_and(|w| w.selection.0 == w.selection.1) {
                job.sleep(15.0)?;
            }
        }
        let words = after.map(|w| (w, true)).or(replaces.map(|w| (w, false))).filter(|(w, _)| !blank(w));
        let Some(now) = el.as_ref().and_then(|e| self.writing(e)) else {
            // An app that says nothing about its text. The old way of choosing words may still know it.
            if let Some((w, behind)) = words {
                let Some(el) = &el else { return say("CANNOT_SELECT") };
                self.choose_words(el, w, behind, job)?;
                return Ok(None);
            }
            let picked = self.picked.borrow();
            if let Some(p) = picked.as_ref().filter(|p| p.place.is_none()) {
                if self.picture(p.seen).is_some_and(|s| crate::computer_paper::text_drawn(&s.picture, ((p.p.0 - s.frame.x) * s.scale(), (p.p.1 - s.frame.y) * s.scale()), s.scale())) {
                    return say("TEXT_DRAWN");
                }
            }
            return Ok(None);
        };
        if let Some((w, behind)) = words {
            if let Err(why) = self.choose_words(&now.el, w, behind, job) {
                // Already behind them on that line (a terminal does not let anyone move its caret).
                let (_, end) = line_around(&now.text, now.selection.0);
                let there = find_words(&now.text, now.selection.0, w);
                let fine = behind && matches!(&why, Fail::Say(e) if e == "CANNOT_SELECT") && now.selection.0 == now.selection.1 && there.is_some_and(|(_, to)| now.selection.0 >= to && now.selection.0 <= end && line_around(&now.text, to).1 == end);
                return if fine { Ok(Some(now)) } else { Err(why) };
            }
            return Ok(self.writing(&now.el));
        }
        let (selected, line) = (now.selected(), now.line());
        let state = Before { selected: &selected, line: &line, one_line: now.one_line, by_spot: self.picked.borrow().is_some(), chose_all: self.chose_all.get(), typing };
        if let Some((code, words)) = in_the_way(&state) {
            return Err(there(code, words.to_string()));
        }
        Ok(Some(now))
    }

    pub fn has_keys(&self, el: &IUIAutomationElement) -> bool {
        self.focused_element().is_some_and(|(f, _)| self.same(&f, el))
    }

    /// Reads what was typed. Says what stands there when the app changed some of its words.
    pub fn after_writing(&self, was: Writing, sent: &str, job: &Job) -> R<Option<String>> {
        // Return and Tab in a one-line field do something else than write.
        if was.part || was.one_line && sent.contains(['\n', '\r', '\t']) {
            return Ok(None);
        }
        let read = || {
            let now = self.writing(&was.el).filter(|n| !n.part)?;
            let (from, mut to) = written(&was.text, was.selection, &now.text)?;
            // An address bar completes what was typed and selects its own part.
            if now.selection.1 == to && now.selection.0 > from && now.selection.0 < to {
                to = now.selection.0;
            }
            Some(String::from_utf16_lossy(&now.text[from..to]))
        };
        let start = Instant::now();
        let mut now = read();
        while let Some(n) = now.as_ref().filter(|n| !as_sent(sent, n)) {
            // A page tells what was typed a moment later than it shows it.
            if start.elapsed() > Duration::from_millis(if arriving(sent, n) { 700 } else { 150 }) {
                break;
            }
            job.sleep(8.0)?;
            now = read();
        }
        let Some(now) = now else { return Ok(None) };
        let head = was.text[was.selection.0.saturating_sub(40)..was.selection.0].to_vec();
        if as_sent(sent, &now) {
            self.written.borrow_mut().push(Written { el: was.el, before: head, text: sent.to_string() });
            return Ok(None);
        }
        // Nothing, or something else altogether: the caller looks at that.
        Ok((!arriving(sent, &now) && corrected(sent, &now)).then_some(now))
    }

    /// The last word of a text is often corrected only when the keyboard leaves: one more look when the batch is over.
    pub fn last_look(&self) -> Vec<String> {
        self.written.borrow_mut().drain(..).filter_map(|w| {
            let now = self.writing(&w.el).filter(|n| !n.part)?;
            if plain(&String::from_utf16_lossy(&now.text)).contains(&plain(&w.text)) {
                return None;
            }
            let from = if w.before.is_empty() { 0 } else { now.text.windows(w.before.len()).position(|x| x == w.before)? + w.before.len() };
            let to = if w.text.contains(['\n', '\r']) { (from + units(&w.text).len()).min(now.text.len()) } else { line_around(&now.text, from).1 };
            let reads = String::from_utf16_lossy(&now.text[from..to]);
            (!as_sent(&w.text, &reads) && !arriving(&w.text, &reads) && corrected(&w.text, &reads)).then_some(reads)
        }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_field_is_found_in_the_words_of_its_page() {
        let page = units("Name\nred\nred\nWho waters?");
        assert_eq!(field_in(&page, (10, 10), "red"), Some((9, 12)));
        assert_eq!(field_in(&page, (6, 7), "red"), Some((5, 8)));
        assert_eq!(field_in(&page, (20, 20), "red"), None);
        // Another field has the keyboard: only a text that is there once can be told apart.
        assert_eq!(field_in(&page, (0, 0), "Who waters?"), Some((13, 24)));
        assert_eq!(field_in(&page, (0, 0), "blue"), None);
        assert_eq!(field_in(&units("a\r\nb"), (3, 4), "a\nb"), Some((0, 4)));
    }
}
