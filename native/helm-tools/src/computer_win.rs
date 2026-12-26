//! Computer use on Windows: UI Automation for reading and pressing, GDI for screenshots, SendInput for keys.
//!
//! The Mac helper's promises hold here too. The user's pointer is never moved: a click goes through UI Automation
//! when the element allows it, else as window messages to the window at that point. Only `real_mouse` (or an app Helm
//! has learned ignores messages) really moves it, and it is put straight back. Coordinates in and out are the
//! same logical pixels Electron uses.

#![allow(non_upper_case_globals)]

use crate::computer_paper::{over_all_displays, Picture};
use crate::computer_text::{erases, selects_all};
use crate::computer_tree::{clip, diff, NOTHING_CHANGED, is_secure, label_of, looks_like_card, page_address, quote, render, tree_options, Attrs, Rect, Snapshot, Source, TreeOptions, Walker};
use crate::win_rules::{find_words, frame_owner, is_classic_box, is_shared_host, is_web_page, keys_stopped, line_at, not_in_front, pick_app, plain, spellings, the_place, OpenApp};
use serde_json::{json, Map, Value};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};
use std::mem::size_of;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{w, BOOL, BSTR, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC, GetMonitorInfoW, MonitorFromWindow, ReleaseDC, ScreenToClient, SelectObject, HDC, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::System::Variant::{VariantClear, VARIANT, VT_BOOL, VT_BSTR, VT_I4, VT_R8};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::HiDpi::{GetDpiForSystem, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::*;

mod forms;
#[path = "computer_win_draw.rs"]
mod draw;
#[path = "computer_win_find.rs"]
mod find;
#[path = "computer_win_hands.rs"]
mod hands;
#[path = "computer_win_pixels.rs"]
mod pixels;
#[path = "computer_win_text.rs"]
mod text;
#[path = "computer_win_watch.rs"]
pub mod watch;

use hands::MARK;

const HELPER_VERSION: &str = "win-5";

/// What Helm may ask of this helper, by the names the Mac's helper uses. Only what was seen to work on a real Windows.
fn capabilities() -> Value {
    json!({"time": true, "user_input": true, "typing": true, "drag": true, "paper": true, "find": true, "sections": true, "whole": true, "pixels": true, "logins": true})
}
const PW_RENDERFULLCONTENT: u32 = 2;
const MK_LBUTTON: usize = 1;
const MK_RBUTTON: usize = 2;

static ABORT_GEN: AtomicUsize = AtomicUsize::new(0);
static OUT: Mutex<()> = Mutex::new(());

/// The helper's own clock.
fn now_ms() -> f64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

fn write_line(v: &Value) {
    let _guard = OUT.lock();
    let mut out = std::io::stdout().lock();
    let mut line = v.clone();
    line["time_ms"] = json!(now_ms());
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

enum Fail {
    Say(String),
    /// The app does not have the keyboard: nothing (more) was sent.
    NotInFront(String),
    /// The words a step names cannot be used; what stands there instead.
    There(&'static str, String),
    Aborted,
}

impl Fail {
    /// The JSON both a failed step and a failed call carry.
    fn told(&self) -> Value {
        match self {
            Fail::Say(error) => json!({"error": error}),
            Fail::NotInFront(error) => json!({"error": error, "focusRefused": true}),
            // A card number is never repeated, not even to say that it is in the way.
            Fail::There(code, words) => json!({"error": code, "there": if looks_like_card(words) { "a number Helm does not repeat".to_string() } else { clip(words.trim(), 120) }}),
            Fail::Aborted => json!({"error": "Stopped (Esc).", "aborted": true}),
        }
    }
}
type R<T> = Result<T, Fail>;

fn say<T>(s: impl Into<String>) -> R<T> {
    Err(Fail::Say(s.into()))
}

struct Job {
    generation: usize,
}

impl Job {
    fn aborted(&self) -> bool {
        ABORT_GEN.load(Ordering::SeqCst) != self.generation
    }

    fn check(&self) -> R<()> {
        if self.aborted() {
            Err(Fail::Aborted)
        } else {
            Ok(())
        }
    }

    fn sleep(&self, ms: f64) -> R<()> {
        let end = Instant::now() + Duration::from_secs_f64(ms.max(0.0) / 1000.0);
        loop {
            self.check()?;
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            std::thread::sleep(left.min(Duration::from_millis(10)));
        }
    }
}

fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn wide_text(buf: &[u16]) -> String {
    let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

// ------------------------------------------------------------------ logical pixels

fn scale() -> f64 {
    let dpi = unsafe { GetDpiForSystem() };
    if dpi == 0 {
        1.0
    } else {
        f64::from(dpi) / 96.0
    }
}

fn to_screen(x: f64, y: f64) -> POINT {
    let s = scale();
    POINT { x: (x * s).round() as i32, y: (y * s).round() as i32 }
}

fn logical(r: RECT) -> Rect {
    let s = scale();
    Rect { x: f64::from(r.left) / s, y: f64::from(r.top) / s, w: f64::from(r.right - r.left) / s, h: f64::from(r.bottom - r.top) / s }
}

// ------------------------------------------------------------------ apps and windows

#[derive(Clone)]
struct AppRef {
    pid: u32,
    name: String,
    bundle_id: String,
}

#[derive(Clone)]
struct TopWindow {
    hwnd: HWND,
    /// The app's own process, also for a Store app (Windows says the frame's).
    pid: u32,
    title: String,
    store: bool,
}

const STORE_FRAME: &str = "ApplicationFrameWindow";
const STORE_APP: PCWSTR = w!("Windows.UI.Core.CoreWindow");

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn process_of(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

/// The process whose app a top window shows.
fn owner_of(hwnd: HWND) -> u32 {
    static SEEN: Mutex<Vec<(isize, u32)>> = Mutex::new(Vec::new());
    let host = process_of(hwnd);
    if class_of(hwnd) != STORE_FRAME {
        return host;
    }
    let key = hwnd.0 as isize;
    let inside = unsafe { FindWindowExW(Some(hwnd), None, STORE_APP, PCWSTR::null()) }.ok().map(process_of);
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let remembered = seen.iter().find(|(h, _)| *h == key).map(|(_, p)| *p).filter(|p| exe_path(*p).is_some());
    let same_title = || {
        let mut buf = [0u16; 512];
        let title = if unsafe { GetWindowTextW(hwnd, &mut buf) } > 0 { HSTRING::from(wide_text(&buf)) } else { return None };
        unsafe { FindWindowExW(None, None, STORE_APP, PCWSTR(title.as_ptr())) }.ok().map(process_of)
    };
    let owner = frame_owner(host, inside, remembered, if inside.is_none() && remembered.is_none() { same_title() } else { None });
    if owner != host {
        seen.retain(|(h, _)| *h != key && unsafe { IsWindow(Some(HWND(*h as *mut core::ffi::c_void))) }.as_bool());
        seen.push((key, owner));
    }
    owner
}

/// Can the person see it, if nothing lies over it?
fn on_screen(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    unsafe {
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size_of::<u32>() as u32);
        cloaked == 0 && IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool()
    }
}

unsafe extern "system" fn collect_window(hwnd: HWND, list: LPARAM) -> BOOL {
    let out = unsafe { &mut *(list.0 as *mut Vec<TopWindow>) };
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || !GetWindow(hwnd, GW_OWNER).unwrap_or_default().is_invalid() {
            return true.into();
        }
        if (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW.0 != 0 {
            return true.into();
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size_of::<u32>() as u32);
        if cloaked != 0 {
            return true.into();
        }
        let mut buf = [0u16; 512];
        let n = GetWindowTextW(hwnd, &mut buf);
        if n <= 0 {
            return true.into();
        }
        let pid = owner_of(hwnd);
        out.push(TopWindow { hwnd, pid, title: wide_text(&buf), store: class_of(hwnd) == STORE_FRAME });
    }
    true.into()
}

/// Windows in front-to-back order.
fn top_windows() -> Vec<TopWindow> {
    let mut out: Vec<TopWindow> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect_window), LPARAM(&mut out as *mut Vec<TopWindow> as isize));
    }
    out
}

fn exe_path(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        ok.then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }
}

fn file_description(path: &str) -> Option<String> {
    file_string(path, "FileDescription")
}

fn file_string(path: &str, what: &str) -> Option<String> {
    let wide = HSTRING::from(path);
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(wide.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(PCWSTR(wide.as_ptr()), None, size, data.as_mut_ptr().cast()).ok()?;
        let mut translation: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        if !VerQueryValueW(data.as_ptr().cast(), w!("\\VarFileInfo\\Translation"), &mut translation, &mut len).as_bool() || len < 4 {
            return None;
        }
        let pair = translation as *const u16;
        let key = HSTRING::from(format!("\\StringFileInfo\\{:04x}{:04x}\\{what}", *pair, *pair.add(1)));
        let mut text: *mut core::ffi::c_void = std::ptr::null_mut();
        if !VerQueryValueW(data.as_ptr().cast(), PCWSTR(key.as_ptr()), &mut text, &mut len).as_bool() || len == 0 {
            return None;
        }
        let units = std::slice::from_raw_parts(text as *const u16, len as usize);
        let s = wide_text(units).trim().to_string();
        (!s.is_empty()).then_some(s)
    }
}

fn stem_of(path: &str) -> String {
    let last = path.rsplit(['\\', '/']).next().unwrap_or(path);
    last.strip_suffix(".exe").or_else(|| last.strip_suffix(".EXE")).unwrap_or(last).to_string()
}

/// A Store app (`store`) goes by its window's title, everything else by what its program says it is.
fn app_ref(pid: u32, title: &str, store: bool) -> AppRef {
    let path = exe_path(pid).unwrap_or_default();
    let stem = stem_of(&path);
    let shared = is_shared_host(&stem);
    let name = if (store || shared) && !title.is_empty() { title.to_string() } else { file_description(&path).unwrap_or_else(|| if stem.is_empty() { format!("Process {pid}") } else { stem.clone() }) };
    // Apps that share one program have only their name to go by.
    AppRef { pid, name, bundle_id: if shared { String::new() } else { stem.to_lowercase() } }
}

fn describe_process(pid: u32) -> AppRef {
    match windows_of(pid).first() {
        Some(w) => app_ref(pid, &w.title, w.store),
        None => app_ref(pid, "", false),
    }
}

fn is_helm(pid: u32) -> bool {
    matches!(stem_of(&exe_path(pid).unwrap_or_default()).to_lowercase().as_str(), "helm" | "electron")
}

/// The app that has the keyboard (0: none, as on a locked screen).
fn foreground_pid() -> u32 {
    let h = unsafe { GetForegroundWindow() };
    if h.is_invalid() {
        0
    } else {
        owner_of(h)
    }
}

fn running_apps() -> Vec<(AppRef, Vec<TopWindow>)> {
    let mut order: Vec<u32> = Vec::new();
    let mut by_pid: HashMap<u32, Vec<TopWindow>> = HashMap::new();
    for w in top_windows() {
        if !by_pid.contains_key(&w.pid) {
            order.push(w.pid);
        }
        by_pid.entry(w.pid).or_default().push(w);
    }
    order.into_iter().map(|pid| {
        let wins = by_pid.remove(&pid).unwrap_or_default();
        (wins.first().map_or_else(|| app_ref(pid, "", false), |w| app_ref(pid, &w.title, w.store)), wins)
    }).collect()
}

fn find_app(query: Option<&str>) -> R<AppRef> {
    let q = query.unwrap_or("").trim();
    let not_open = || -> Fail { Fail::Say(format!("{}. Use open_app to start it, or apps to see what is open.", if q.is_empty() { "No app is in front".to_string() } else { format!("\"{q}\" is not open") })) };
    let mut all = running_apps();
    let facts: Vec<OpenApp> = all.iter().map(|(a, wins)| OpenApp { pid: a.pid, name: a.name.clone(), bundle_id: a.bundle_id.clone(), titles: wins.iter().map(|w| w.title.clone()).collect() }).collect();
    match (pick_app(q, foreground_pid(), &facts), q.parse::<u32>()) {
        (Some(at), _) => Ok(all.swap_remove(at).0),
        (None, Ok(pid)) => Ok(app_ref(pid, "", false)),
        _ => Err(not_open()),
    }
}

fn app_info(a: &AppRef) -> Value {
    json!({"name": a.name, "bundleId": a.bundle_id, "pid": a.pid})
}

fn windows_of(pid: u32) -> Vec<TopWindow> {
    top_windows().into_iter().filter(|w| w.pid == pid).collect()
}

fn list_apps() -> Value {
    let front = foreground_pid();
    let apps: Vec<Value> = running_apps().into_iter().map(|(a, wins)| {
        let windows: Vec<Value> = wins.iter().take(8).map(|w| {
            let mut d = json!({"title": w.title});
            if unsafe { IsIconic(w.hwnd).as_bool() } {
                d["minimized"] = json!(true);
            }
            d
        }).collect();
        json!({"name": a.name, "bundleId": a.bundle_id, "pid": a.pid, "active": a.pid == front, "hidden": false, "windows": windows})
    }).collect();
    json!({"apps": apps, "accessibility": true})
}

fn window_frames(query: &str) -> Value {
    let Ok(app) = find_app(Some(query)) else { return json!({"running": false, "windows": []}) };
    let s = scale();
    let list: Vec<Value> = windows_of(app.pid).iter().filter_map(|w| {
        let r = frame_of_window(w.hwnd);
        let (width, height) = (f64::from(r.right - r.left) / s, f64::from(r.bottom - r.top) / s);
        (width > 80.0 && height > 80.0).then(|| json!({"x": f64::from(r.left) / s, "y": f64::from(r.top) / s, "w": width, "h": height}))
    }).collect();
    json!({"running": true, "windows": list, "active": foreground_pid() == app.pid})
}

fn frame_of_window(hwnd: HWND) -> RECT {
    let mut r = RECT::default();
    unsafe {
        if DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut r as *mut RECT).cast(), size_of::<RECT>() as u32).is_err() {
            let _ = GetWindowRect(hwnd, &mut r);
        }
    }
    r
}

fn rect_of(hwnd: HWND) -> Rect {
    logical(frame_of_window(hwnd))
}

// ------------------------------------------------------------------ UI Automation

#[derive(Clone)]
struct El(IUIAutomationElement);

struct Known {
    el: IUIAutomationElement,
    pid: u32,
    seen: usize,
}

struct Ui {
    auto: IUIAutomation,
    cache: IUIAutomationCacheRequest,
    control_view: IUIAutomationCondition,
    parents: IUIAutomationTreeWalker,
    ids: RefCell<HashMap<Vec<i32>, String>>,
    known: RefCell<HashMap<String, Known>>,
    next_id: RefCell<usize>,
    read_count: RefCell<usize>,
    pid_now: RefCell<u32>,
    last_tree: RefCell<HashMap<u32, Snapshot>>,
    clicks: RefCell<Vec<Value>>,
    warp_apps: RefCell<HashSet<String>>,
    /// Where the last click on a spot of a picture put the keyboard, and a select-all since the keys last went elsewhere.
    picked: RefCell<Option<text::Picked>>,
    chose_all: Cell<bool>,
    batch: RefCell<text::Batch>,
    written: RefCell<Vec<text::Written>>,
    drags: RefCell<Vec<Value>>,
    /// The last pictures taken, for as long as somebody may aim at them.
    pictures: RefCell<Vec<Rc<SeenPicture>>>,
    maps: RefCell<find::Maps>,
}

/// A picture of a window, as Helm showed it to the AI.
struct SeenPicture {
    number: i64,
    window: HWND,
    picture: Picture,
    frame: Rect,
    at: Instant,
}

impl SeenPicture {
    fn scale(&self) -> f64 {
        self.picture.width as f64 / self.frame.w.max(1.0)
    }
}

fn runtime_id(el: &IUIAutomationElement) -> Option<Vec<i32>> {
    unsafe {
        let sa = el.GetRuntimeId().ok()?;
        if sa.is_null() {
            return None;
        }
        let upper = SafeArrayGetUBound(sa, 1).ok()?;
        let mut data: *mut core::ffi::c_void = std::ptr::null_mut();
        SafeArrayAccessData(sa, &mut data).ok()?;
        let out = std::slice::from_raw_parts(data as *const i32, (upper + 1) as usize).to_vec();
        let _ = SafeArrayUnaccessData(sa);
        let _ = SafeArrayDestroy(sa);
        Some(out)
    }
}

fn bstr(r: windows::core::Result<BSTR>) -> Option<String> {
    r.ok().map(|b| b.to_string()).filter(|s| !s.is_empty())
}

/// What a cached property holds; the VARIANT is freed.
enum Prop {
    Text(String),
    Int(i32),
    Real(f64),
    Flag(bool),
    Other,
}

fn take_variant(mut v: VARIANT) -> Prop {
    unsafe {
        let inner = &v.Anonymous.Anonymous;
        let out = match inner.vt {
            VT_BSTR => Prop::Text((*inner.Anonymous.bstrVal).to_string()),
            VT_I4 => Prop::Int(inner.Anonymous.lVal),
            VT_R8 => Prop::Real(inner.Anonymous.dblVal),
            VT_BOOL => Prop::Flag(inner.Anonymous.boolVal.as_bool()),
            _ => Prop::Other,
        };
        let _ = VariantClear(&mut v);
        out
    }
}

fn prop(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Prop {
    unsafe { el.GetCachedPropertyValue(id) }.map(take_variant).unwrap_or(Prop::Other)
}

fn prop_text(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<String> {
    match prop(el, id) {
        Prop::Text(t) if !t.is_empty() => Some(t),
        _ => None,
    }
}

fn prop_flag(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<bool> {
    match prop(el, id) {
        Prop::Flag(b) => Some(b),
        _ => None,
    }
}

/// The Mac's role names, so one walker and one set of rules serve both systems.
fn roles(ct: UIA_CONTROLTYPE_ID, password: bool, dialog: bool, web: bool, lines: bool) -> (&'static str, &'static str) {
    match ct {
        UIA_ButtonControlTypeId => ("AXButton", ""),
        UIA_CheckBoxControlTypeId => ("AXCheckBox", ""),
        UIA_RadioButtonControlTypeId => ("AXRadioButton", ""),
        UIA_EditControlTypeId if password => ("AXTextField", "AXSecureTextField"),
        UIA_EditControlTypeId if lines => ("AXTextArea", ""),
        UIA_EditControlTypeId => ("AXTextField", ""),
        UIA_DocumentControlTypeId if web => ("AXWebArea", ""),
        UIA_DocumentControlTypeId => ("AXTextArea", ""),
        UIA_ComboBoxControlTypeId => ("AXComboBox", ""),
        UIA_SliderControlTypeId => ("AXSlider", ""),
        UIA_SpinnerControlTypeId => ("AXIncrementor", ""),
        UIA_HyperlinkControlTypeId => ("AXLink", ""),
        UIA_MenuItemControlTypeId => ("AXMenuItem", ""),
        UIA_MenuBarControlTypeId => ("AXMenuBar", ""),
        UIA_MenuControlTypeId => ("AXMenu", ""),
        UIA_SplitButtonControlTypeId => ("AXMenuButton", ""),
        UIA_ListControlTypeId => ("AXList", ""),
        UIA_ListItemControlTypeId | UIA_DataItemControlTypeId | UIA_TreeItemControlTypeId => ("AXRow", ""),
        UIA_TreeControlTypeId => ("AXOutline", ""),
        UIA_TableControlTypeId | UIA_DataGridControlTypeId => ("AXTable", ""),
        UIA_TabControlTypeId => ("AXTabGroup", ""),
        UIA_TabItemControlTypeId => ("AXRadioButton", "AXTab"),
        UIA_TextControlTypeId => ("AXStaticText", ""),
        UIA_ImageControlTypeId => ("AXImage", ""),
        UIA_ToolBarControlTypeId => ("AXToolbar", ""),
        UIA_WindowControlTypeId if dialog => ("AXDialog", "AXDialog"),
        UIA_WindowControlTypeId => ("AXWindow", ""),
        UIA_ProgressBarControlTypeId => ("AXProgressIndicator", ""),
        UIA_ScrollBarControlTypeId => ("AXScrollBar", ""),
        UIA_ThumbControlTypeId => ("AXHandle", ""),
        UIA_SeparatorControlTypeId => ("AXSplitter", ""),
        _ => ("AXGroup", ""),
    }
}

impl Source<El> for Ui {
    fn id_of(&self, el: &El) -> String {
        self.id_for(&el.0, *self.pid_now.borrow())
    }

    fn read(&self, el: &El) -> Option<Attrs<El>> {
        self.read_attrs(&el.0, true)
    }

    fn visible_from(&self, el: &El) -> usize {
        self.first_shown(&el.0)
    }
}

/// Does this field take more than one line?
fn many_lines(el: &IUIAutomationElement) -> bool {
    const ES_MULTILINE: i32 = 4;
    if prop_text(el, UIA_AriaPropertiesPropertyId).is_some_and(|p| p.to_lowercase().split(';').any(|p| p.trim() == "multiline=true")) {
        return true;
    }
    let hwnd = unsafe { el.CachedNativeWindowHandle() }.unwrap_or_default();
    !hwnd.is_invalid() && is_classic_box(&class_of(hwnd)) && unsafe { GetWindowLongW(hwnd, GWL_STYLE) } & ES_MULTILINE != 0
}

impl Ui {
    fn new() -> windows::core::Result<Ui> {
        unsafe {
            let auto: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
            let cache = auto.CreateCacheRequest()?;
            for p in [UIA_ControlTypePropertyId, UIA_NamePropertyId, UIA_IsEnabledPropertyId, UIA_HasKeyboardFocusPropertyId, UIA_BoundingRectanglePropertyId, UIA_IsPasswordPropertyId, UIA_HelpTextPropertyId, UIA_ValueValuePropertyId, UIA_ToggleToggleStatePropertyId, UIA_RangeValueValuePropertyId, UIA_SelectionItemIsSelectedPropertyId, UIA_IsDialogPropertyId, UIA_ProcessIdPropertyId, UIA_FrameworkIdPropertyId, UIA_AriaPropertiesPropertyId, UIA_NativeWindowHandlePropertyId] {
                cache.AddProperty(p)?;
            }
            let control_view = auto.ControlViewCondition()?;
            let parents = auto.ControlViewWalker()?;
            Ok(Ui { auto, cache, control_view, parents, ids: Default::default(), known: Default::default(), next_id: RefCell::new(1), read_count: RefCell::new(0), pid_now: RefCell::new(0), last_tree: Default::default(), clicks: Default::default(), warp_apps: Default::default(), picked: Default::default(), chose_all: Cell::new(false), batch: Default::default(), written: Default::default(), drags: Default::default(), pictures: Default::default(), maps: Default::default() })
        }
    }

    fn id_for(&self, el: &IUIAutomationElement, pid: u32) -> String {
        let seen = *self.read_count.borrow();
        let Some(key) = runtime_id(el) else {
            let id = format!("e{}", self.next_id.replace_with(|n| *n + 1));
            self.known.borrow_mut().insert(id.clone(), Known { el: el.clone(), pid, seen });
            return id;
        };
        if let Some(id) = self.ids.borrow().get(&key) {
            if let Some(k) = self.known.borrow_mut().get_mut(id) {
                k.seen = seen;
                k.el = el.clone();
            }
            return id.clone();
        }
        let id = format!("e{}", self.next_id.replace_with(|n| *n + 1));
        self.ids.borrow_mut().insert(key, id.clone());
        self.known.borrow_mut().insert(id.clone(), Known { el: el.clone(), pid, seen });
        id
    }

    fn trim_ids(&self) {
        if self.known.borrow().len() <= 20_000 {
            return;
        }
        let keep = self.read_count.borrow().saturating_sub(3);
        self.known.borrow_mut().retain(|_, k| k.seen >= keep);
        let known = self.known.borrow();
        self.ids.borrow_mut().retain(|_, id| known.contains_key(id));
    }

    fn element(&self, id: &str) -> R<(IUIAutomationElement, u32)> {
        match self.known.borrow().get(id) {
            Some(k) => Ok((k.el.clone(), k.pid)),
            None => say(format!("Unknown id {id}: read the app again (tree) and use an id from that list.")),
        }
    }

    fn cached(&self, el: &IUIAutomationElement) -> Option<IUIAutomationElement> {
        unsafe { el.BuildUpdatedCache(&self.cache).ok() }
    }

    fn children(&self, el: &IUIAutomationElement) -> Vec<El> {
        self.children_with(el, &self.cache)
    }

    fn children_with(&self, el: &IUIAutomationElement, cache: &IUIAutomationCacheRequest) -> Vec<El> {
        unsafe {
            let Ok(found) = el.FindAllBuildCache(TreeScope_Children, &self.control_view, cache) else { return Vec::new() };
            let n = found.Length().unwrap_or(0);
            (0..n).filter_map(|i| found.GetElement(i).ok().map(El)).collect()
        }
    }

    /// `el` must carry the cached properties, as everything from `children` does.
    fn read_attrs(&self, el: &IUIAutomationElement, kids: bool) -> Option<Attrs<El>> {
        unsafe {
            let ct = el.CachedControlType().ok()?;
            let password = el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false);
            let dialog = prop_flag(el, UIA_IsDialogPropertyId).unwrap_or(false);
            let web = ct == UIA_DocumentControlTypeId && bstr(el.CachedFrameworkId()).is_some_and(|f| is_web_page(&f));
            let (role, subrole) = roles(ct, password, dialog, web, ct == UIA_EditControlTypeId && !password && many_lines(el));
            let mut a = Attrs::<El> { role: role.to_string(), subrole: subrole.to_string(), ..Default::default() };
            a.title = bstr(el.CachedName());
            a.help = bstr(el.CachedHelpText());
            a.enabled = el.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true);
            a.focused = el.CachedHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false);
            if web {
                a.address = prop_text(el, UIA_ValueValuePropertyId).and_then(|v| page_address(&v));
            } else if !password {
                a.value = prop_text(el, UIA_ValueValuePropertyId);
                // Some editors only give their words as a text.
                if a.value.is_none() && role == "AXTextArea" {
                    a.value = text::text_pattern(el).and_then(|t| t.DocumentRange().ok()).map(|r| text::words_of(&r, 200_000)).filter(|t| !t.trim().is_empty());
                }
            }
            if role == "AXCheckBox" {
                if let Prop::Int(n) = prop(el, UIA_ToggleToggleStatePropertyId) {
                    a.num_value = Some(f64::from(n));
                }
            } else if role == "AXRadioButton" || role == "AXRow" {
                let on = prop_flag(el, UIA_SelectionItemIsSelectedPropertyId).unwrap_or(false);
                if role == "AXRadioButton" && subrole != "AXTab" {
                    a.num_value = Some(if on { 1.0 } else { 0.0 });
                } else {
                    a.selected = on;
                }
            } else if matches!(role, "AXSlider" | "AXIncrementor" | "AXProgressIndicator") {
                if let Prop::Real(n) = prop(el, UIA_RangeValueValuePropertyId) {
                    a.num_value = Some(n);
                }
            }
            a.frame = el.CachedBoundingRectangle().ok().map(logical);
            if kids {
                a.children = self.children(el);
            }
            Some(a)
        }
    }

    fn fresh(&self, el: &IUIAutomationElement) -> Option<(IUIAutomationElement, Attrs<El>)> {
        let c = self.cached(el)?;
        let a = self.read_attrs(&c, false)?;
        Some((c, a))
    }

    fn snapshot(&self, app: &AppRef, window_query: Option<&str>, opts: TreeOptions, scope: Option<&str>) -> R<Snapshot> {
        *self.read_count.borrow_mut() += 1;
        *self.pid_now.borrow_mut() = app.pid;
        let wins = windows_of(app.pid);
        let root_win = match window_query.map(str::to_lowercase).filter(|q| !q.is_empty()) {
            Some(q) => match wins.iter().find(|w| w.title.to_lowercase() == q).or_else(|| wins.iter().find(|w| w.title.to_lowercase().contains(&q))) {
                Some(w) => Some(w.clone()),
                None => return say(format!("{} has no window called \"{}\". Its windows: {}", app.name, window_query.unwrap_or(""), wins.iter().map(|w| format!("\"{}\"", w.title)).collect::<Vec<_>>().join(", "))),
            },
            None => wins.first().cloned(),
        };
        let Some(win) = root_win else {
            return Ok(Snapshot { pid: app.pid, window: String::new(), nodes: Vec::new(), header: format!("{} · no window", app.name), truncated: 0, focused_id: None, elements: 0, whole: Vec::new() });
        };
        let root = unsafe { self.auto.ElementFromHandleBuildCache(win.hwnd, &self.cache) };
        let Ok(root) = root else { return say(format!("{} could not be read.", app.name)) };
        if scope == Some("menubar") {
            let bar = self.children(&root.clone()).into_iter().find(|c| unsafe { c.0.CachedControlType() }.map(|t| t == UIA_MenuBarControlTypeId).unwrap_or(false));
            let Some(bar) = bar else { return say(format!("{} has no menu bar.", app.name)) };
            let mut w = Walker::new(self, TreeOptions { menus: true, ..opts });
            w.walk(&bar, 0, 0, None, None, false);
            return Ok(Snapshot { pid: app.pid, window: String::new(), header: format!("{} · menu bar", app.name), truncated: w.truncated, focused_id: None, elements: w.elements, nodes: w.nodes, whole: Vec::new() });
        }
        let mut header = format!("{} · window {}", app.name, quote(&win.title, 60));
        if wins.len() > 1 {
            header += &format!(" ({} windows)", wins.len());
        }
        let mut w = Walker::new(self, opts);
        w.walk(&El(root), 0, 0, None, None, false);
        w.drop_root("AXWindow");
        let focused_id = w.focused_id.clone();
        let (nodes, truncated, elements) = (std::mem::take(&mut w.nodes), w.truncated, w.elements);
        let whole = std::mem::take(&mut w.whole);
        drop(w);
        self.trim_ids();
        let snap = Snapshot { pid: app.pid, window: win.title.clone(), nodes, header, truncated, focused_id, elements, whole };
        self.last_tree.borrow_mut().insert(app.pid, snap.clone());
        Ok(snap)
    }

    fn read_tree(&self, req: &Value) -> R<Value> {
        let app = find_app(req["app"].as_str())?;
        // Helm keeps a filled page covered until it is gone. A closed app has to say so (the Mac's words).
        if req["forms"].as_bool() == Some(true) && exe_path(app.pid).is_none() {
            return say(format!("Process {} is not running. Use apps to find the app again.", app.pid));
        }
        let s = self.snapshot(&app, req["window"].as_str(), tree_options(req), req["scope"].as_str())?;
        let mut out = json!({"app": app_info(&app), "window": s.window, "text": render(&s), "count": s.nodes.len(), "elements": s.elements, "truncated": s.truncated > 0, "focused": s.focused_id});
        if !s.whole.is_empty() {
            out["whole"] = s.whole.iter().map(crate::computer_tree::whole_json).collect();
        }
        Ok(out)
    }

    fn collect_texts(&self, el: &IUIAutomationElement, depth: usize, texts: &mut Vec<String>) {
        if depth >= 6 || texts.len() >= 12 {
            return;
        }
        let Some(c) = self.cached(el) else { return };
        let Some(a) = self.read_attrs(&c, true) else { return };
        if a.role == "AXStaticText" {
            if let Some(t) = a.value.clone().or(a.title.clone()) {
                texts.push(t);
            }
        }
        if a.role == "AXButton" {
            if let Some(t) = &a.title {
                texts.push(format!("[{t}]"));
            }
        }
        for k in &a.children {
            self.collect_texts(&k.0, depth + 1, texts);
        }
    }

    fn dialog_context(&self, el: &IUIAutomationElement) -> Option<String> {
        let mut cur = el.clone();
        for _ in 0..25 {
            let (c, a) = self.fresh(&cur)?;
            if a.role == "AXDialog" {
                let mut texts = Vec::new();
                self.collect_texts(&c, 0, &mut texts);
                return Some(clip(&texts.join(" "), 300));
            }
            if a.role == "AXWindow" {
                return None;
            }
            cur = unsafe { self.parents.GetParentElement(&c) }.ok()?;
        }
        None
    }

    fn describe(&self, el: &IUIAutomationElement, pid: u32, id: Option<&str>) -> Value {
        let mut d = Map::new();
        if let Some(id) = id {
            d.insert("id".into(), json!(id));
        }
        let app = describe_process(pid);
        d.insert("app".into(), app_info(&app));
        let Some((c, a)) = self.fresh(el) else {
            d.insert("gone".into(), json!(true));
            return Value::Object(d);
        };
        d.insert("role".into(), json!(a.role));
        d.insert("subrole".into(), json!(a.subrole));
        d.insert("label".into(), json!(label_of(&a)));
        d.insert("secure".into(), json!(is_secure(&a)));
        if !is_secure(&a) {
            if let Some(v) = &a.value {
                d.insert("value".into(), json!(clip(v, 200)));
            }
        }
        if let Some(url) = &a.address {
            d.insert("url".into(), json!(url));
        }
        if let Some(name) = self.field_name(&c, &a) {
            d.insert("name".into(), json!(name));
        }
        d.insert("enabled".into(), json!(a.enabled));
        if let Some(f) = a.frame {
            d.insert("frame".into(), json!([f.x, f.y, f.w, f.h]));
        }
        if let Some(text) = self.dialog_context(&c) {
            d.insert("dialog".into(), json!({"kind": "dialog", "text": text}));
        }
        Value::Object(d)
    }

    /// The app an element belongs to. A process without a window of its own (a Store app's title bar, a web view)
    /// draws in another app's window: `window` is that app.
    fn pid_of(&self, el: &IUIAutomationElement, window: impl FnOnce() -> Option<u32>) -> u32 {
        let own = unsafe { el.CachedProcessId().unwrap_or(0) as u32 };
        if windows_of(own).is_empty() {
            window().unwrap_or(own)
        } else {
            own
        }
    }

    fn resolve_targets(&self, req: &Value) -> R<Value> {
        let mut out: Vec<Value> = Vec::new();
        for t in req["targets"].as_array().map(Vec::as_slice).unwrap_or(&[]).iter().take(50) {
            if let Some(id) = t["id"].as_str() {
                let known = self.known.borrow().get(id).map(|k| (k.el.clone(), k.pid));
                out.push(match known {
                    Some((el, pid)) => self.describe(&el, pid, Some(id)),
                    None => json!({"id": id, "unknown": true}),
                });
            } else if let (Some(x), Some(y)) = (t["x"].as_f64(), t["y"].as_f64()) {
                match unsafe { self.auto.ElementFromPointBuildCache(to_screen(x, y), &self.cache) } {
                    Ok(el) => {
                        let pid = self.pid_of(&el, || process_at(x, y));
                        let id = self.id_for(&el, pid);
                        out.push(self.describe(&el, pid, Some(&id)));
                    }
                    Err(_) => out.push(json!({"x": x, "y": y, "unknown": true})),
                }
            } else if t["focused"].as_bool() == Some(true) {
                match unsafe { self.auto.GetFocusedElementBuildCache(&self.cache) } {
                    Ok(el) => {
                        let pid = self.pid_of(&el, || Some(foreground_pid()).filter(|p| *p != 0));
                        let id = self.id_for(&el, pid);
                        out.push(self.describe(&el, pid, Some(&id)));
                    }
                    Err(_) => out.push(json!({"focused": true, "unknown": true})),
                }
            } else {
                out.push(json!({"unknown": true}));
            }
        }
        let front = describe_process(foreground_pid());
        Ok(json!({"targets": out, "frontmost": app_info(&front)}))
    }

    fn focused_element(&self) -> Option<(IUIAutomationElement, Attrs<El>)> {
        let el = unsafe { self.auto.GetFocusedElementBuildCache(&self.cache) }.ok()?;
        let a = self.read_attrs(&el, false)?;
        Some((el, a))
    }

    fn refuse_secure(&self, a: Option<&Attrs<El>>) -> R<()> {
        if a.is_some_and(is_secure) {
            say("SECURE_FIELD")
        } else {
            Ok(())
        }
    }

    /// The keys go by a field's name now, or somewhere new.
    fn forget_place(&self) {
        *self.picked.borrow_mut() = None;
        self.chose_all.set(false);
    }

    fn picture(&self, number: Option<i64>) -> Option<Rc<SeenPicture>> {
        self.pictures.borrow().iter().find(|p| Some(p.number) == number && p.at.elapsed() < Duration::from_secs(60)).cloned()
    }

    fn note_click(&self, method: &str, pid: Option<u32>) {
        let mut r = json!({"method": method});
        if let Some(pid) = pid {
            let a = describe_process(pid);
            r["bundleId"] = json!(a.bundle_id);
            r["app"] = json!(a.name);
        }
        self.clicks.borrow_mut().push(r);
    }

    /// The click through UI Automation alone, when the element allows it. True = done, and no pointer was involved.
    fn click_by_ui(&self, el: &IUIAutomationElement, a: &Attrs<El>, what: &str) -> bool {
        if what != "click" {
            return false;
        }
        unsafe {
            // Before anything that could act on it: a click on a text field only focuses it.
            if matches!(a.role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXWebArea") {
                return el.SetFocus().is_ok();
            }
            if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                if p.Invoke().is_ok() {
                    return true;
                }
            }
            if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
                if p.Toggle().is_ok() {
                    return true;
                }
            }
            if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                if p.Select().is_ok() {
                    return true;
                }
            }
            if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(UIA_LegacyIAccessiblePatternId) {
                if p.DoDefaultAction().is_ok() {
                    return true;
                }
            }
        }
        false
    }

    fn center(&self, el: &IUIAutomationElement, id: &str) -> R<(f64, f64)> {
        match self.fresh(el).and_then(|(_, a)| a.frame).filter(|f| f.w > 0.0 && f.h > 0.0) {
            Some(f) => Ok((f.x + f.w / 2.0, f.y + f.h / 2.0)),
            None => say(format!("{id} has no place on screen (it may be hidden or gone): read the tree again.")),
        }
    }

    fn needs_real(&self, pid: Option<u32>, asked: bool) -> bool {
        asked || pid.is_some_and(|p| self.warp_apps.borrow().contains(&describe_process(p).bundle_id))
    }

    fn deliver_click(&self, x: f64, y: f64, pid: Option<u32>, right: bool, count: usize, real: bool, job: &Job) -> R<()> {
        hands::wait(job)?;
        // Both kinds of click go to whatever window is on top at that spot.
        if pid.is_some_and(|p| !shows_at(x, y, p)) {
            return say("Another app's window is over that spot, so a click would land in it. Nothing was clicked.");
        }
        // Edge and programs built like it take two quiet clicks as two single ones: no word is chosen. The real pointer
        // it is, as for a drag there.
        let page = || class_of(unsafe { GetAncestor(WindowFromPoint(to_screen(x, y)), GA_ROOT) }).starts_with("Chrome_WidgetWin");
        let double = count > 1 && std::env::var("HELM_COMPUTER_NO_WARP").as_deref() != Ok("1") && page();
        if self.needs_real(pid, real) || double {
            real_click(x, y, right, count)?;
            self.note_click("warp", pid);
            return Ok(());
        }
        if pid.is_none() {
            return say("There is no app window at that point.");
        }
        post_click(x, y, right, count)?;
        self.note_click("pid", pid);
        Ok(())
    }

    fn menu_press(&self, app: &AppRef, path: &[String]) -> R<String> {
        if path.is_empty() {
            return say("menu needs path like [\"File\", \"Save\"]");
        }
        let Some(win) = windows_of(app.pid).into_iter().next() else { return say("This app has no menu bar.") };
        let Ok(root) = (unsafe { self.auto.ElementFromHandleBuildCache(win.hwnd, &self.cache) }) else { return say("This app has no menu bar.") };
        let bar = self.children(&root).into_iter().find(|c| unsafe { c.0.CachedControlType() }.map(|t| t == UIA_MenuBarControlTypeId).unwrap_or(false));
        let Some(bar) = bar else { return say("This app has no menu bar.") };
        let mut items = self.children(&bar.0);
        for (i, name) in path.iter().enumerate() {
            let want = name.to_lowercase().replace("...", "…");
            let titles: Vec<String> = items.iter().map(|e| self.read_attrs(&e.0, false).and_then(|a| a.title).unwrap_or_default()).collect();
            let at = titles.iter().position(|t| t.to_lowercase() == want).or_else(|| titles.iter().position(|t| t.to_lowercase().starts_with(&want)));
            let Some(at) = at else {
                let some: Vec<&str> = titles.iter().filter(|t| !t.is_empty()).take(20).map(String::as_str).collect();
                return say(format!("No menu item \"{name}\". There: {}", some.join(", ")));
            };
            let item = items[at].0.clone();
            if i == path.len() - 1 {
                if self.read_attrs(&item, false).is_some_and(|a| !a.enabled) {
                    return say(format!("\"{}\" is greyed out right now.", path.join(" > ")));
                }
                let invoked = unsafe { item.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId).and_then(|p| p.Invoke()) };
                if invoked.is_err() {
                    return say(format!("Could not choose \"{}\".", path.join(" > ")));
                }
            } else {
                let _ = unsafe { item.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId).and_then(|p| p.Expand()) };
                std::thread::sleep(Duration::from_millis(120));
                items = self.children(&item);
                // Some apps put the open menu under the window instead of under the item.
                if items.is_empty() {
                    if let Some(popup) = self.children(&root).into_iter().find(|c| unsafe { c.0.CachedControlType() }.map(|t| t == UIA_MenuControlTypeId).unwrap_or(false)) {
                        items = self.children(&popup.0);
                    }
                }
            }
        }
        Ok(path.join(" > "))
    }

    fn find_by_label(&self, app: &AppRef, label: &str, role: Option<&str>) -> Option<String> {
        let want = label.to_lowercase();
        let opts = TreeOptions { max_nodes: 600, max_depth: 40, deadline: Instant::now() + Duration::from_millis(400), menus: false, whole: false, forms: false };
        let s = self.snapshot(app, None, opts, None).ok()?;
        s.nodes.iter().find(|n| n.line.to_lowercase().contains(&want) && role.is_none_or(|r| n.line.contains(&format!(" {r}")))).map(|n| n.id.clone())
    }

    /// Selects exactly the words a step names in the text that has the keyboard, so what is typed next takes their
    /// place, or puts the caret behind them. Anything unsure stops the step before a key is sent.
    fn choose_words(&self, el: &IUIAutomationElement, words: &str, after: bool, job: &Job) -> R<()> {
        let no = |_| Fail::Say("CANNOT_SELECT".into());
        let read = |r: &IUIAutomationTextRange, most: i32| unsafe { r.GetText(most) }.map(|t| t.to_string()).unwrap_or_default();
        unsafe {
            if let Some(hwnd) = el.CurrentNativeWindowHandle().ok().filter(|h| !h.is_invalid() && is_classic_box(&class_of(*h))) {
                return choose_in_box(hwnd, words, after);
            }
            let text = el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId).map_err(no)?;
            let chosen = || text.GetSelection().and_then(|all| all.GetElement(0));
            let now = chosen().map_err(no)?;
            if !after && plain(&read(&now, 5000)) == plain(words) {
                return Ok(());
            }
            let line = now.Clone().map_err(no)?;
            line.ExpandToEnclosingUnit(TextUnit_Line).map_err(no)?;
            let (mut hits, mut near) = (Vec::new(), Vec::new());
            for spelling in spellings(words) {
                let rest = text.DocumentRange().map_err(no)?;
                while hits.len() < 500 {
                    job.check()?;
                    let Ok(hit) = rest.FindText(&BSTR::from(spelling.as_str()), false, false) else { break };
                    if hit.CompareEndpoints(TextPatternRangeEndpoint_Start, &hit, TextPatternRangeEndpoint_End).map_err(no)? >= 0 {
                        break;
                    }
                    let starts = hit.CompareEndpoints(TextPatternRangeEndpoint_Start, &line, TextPatternRangeEndpoint_End).map_err(no)?;
                    let ends = hit.CompareEndpoints(TextPatternRangeEndpoint_End, &line, TextPatternRangeEndpoint_Start).map_err(no)?;
                    near.push(starts < 0 && ends > 0);
                    rest.MoveEndpointByRange(TextPatternRangeEndpoint_Start, &hit, TextPatternRangeEndpoint_End).map_err(no)?;
                    hits.push(hit);
                }
                if !hits.is_empty() {
                    break;
                }
            }
            let Some(at) = the_place(&near) else {
                let picked = read(&now, 200);
                return Err(Fail::There("NOT_THERE", if plain(&picked).is_empty() { read(&line, 200) } else { picked }));
            };
            let hit = &hits[at];
            if after {
                hit.MoveEndpointByRange(TextPatternRangeEndpoint_Start, hit, TextPatternRangeEndpoint_End).map_err(no)?;
            }
            hit.Select().map_err(no)?;
            // The app says itself what is selected now: only then do keys go out.
            let end = Instant::now() + Duration::from_millis(200);
            loop {
                let there = chosen().is_ok_and(|c| {
                    let same = |end| c.CompareEndpoints(end, hit, end).is_ok_and(|d| d == 0);
                    same(TextPatternRangeEndpoint_Start) && same(TextPatternRangeEndpoint_End) || !after && plain(&read(&c, 5000)) == plain(words)
                });
                if there {
                    return Ok(());
                }
                if Instant::now() > end {
                    return say("CANNOT_SELECT");
                }
                job.sleep(10.0)?;
            }
        }
    }

    fn run_action(&self, a: &Value, target: &mut Option<AppRef>, reads: &mut Option<String>, job: &Job) -> R<Option<String>> {
        let what = a["do"].as_str().unwrap_or("").to_lowercase();
        let id = a["id"].as_str();
        let point = || a["x"].as_f64().zip(a["y"].as_f64());
        let real = a["real_mouse"].as_bool() == Some(true);
        match what.as_str() {
            "drag" => {
                let app = match target.clone() {
                    Some(t) => t,
                    None => find_app(None)?,
                };
                *target = Some(app.clone());
                self.drag(a, &app, job).map(Some)
            }
            "click" | "double_click" | "right_click" => {
                let right = what == "right_click";
                let count = if what == "double_click" { 2 } else { 1 };
                if let Some(id) = id {
                    let (el, pid) = self.element(id)?;
                    self.forget_place();
                    if let Ok(t) = find_app(Some(&pid.to_string())) {
                        *target = Some(t);
                    }
                    if !real {
                        if let Some((c, attrs)) = self.fresh(&el) {
                            if self.click_by_ui(&c, &attrs, &what) {
                                self.note_click("ax", Some(pid));
                                return Ok(None);
                            }
                        }
                    }
                    let (x, y) = self.center(&el, id)?;
                    activate(pid, job)?;
                    self.deliver_click(x, y, Some(pid), right, count, real, job)?;
                    return Ok(None);
                }
                let Some((mut x, mut y)) = point() else { return say(format!("{what} needs an id (from the tree) or x and y.")) };
                let pid = process_at(x, y).or(target.as_ref().map(|t| t.pid));
                let place = self.place_for((x, y), pid)?;
                if let Some(place) = &place {
                    (x, y) = place.at;
                }
                let (watched, seen) = (a["pixels"].as_bool() == Some(true), a["seen"].as_i64());
                // Text says where a thing went. Without it the picture has to be the same.
                if watched || place.is_none() {
                    self.check_spot((x, y), seen, job)?;
                }
                self.chose_all.set(false);
                *self.picked.borrow_mut() = pid.map(|pid| text::Picked { p: (x, y), pid, place, seen, right, count, real });
                if let Some(p) = pid {
                    activate(p, job)?;
                }
                let click = || self.deliver_click(x, y, pid, right, count, real, job);
                match pid.filter(|_| watched) {
                    Some(p) => self.watched_click((x, y), p, self.needs_real(pid, real), job, click)?,
                    None => click()?,
                }
                Ok(None)
            }
            "type" => {
                let Some(text) = a["text"].as_str() else { return say("type needs text") };
                if looks_like_card(text) {
                    return say("CARD_NUMBER");
                }
                if let Some(id) = id {
                    let (el, pid) = self.element(id)?;
                    if let Ok(t) = find_app(Some(&pid.to_string())) {
                        *target = Some(t);
                    }
                    let fresh = self.fresh(&el);
                    self.refuse_secure(fresh.as_ref().map(|(_, x)| x))?;
                    let chosen = self.chose_all.get() && self.has_keys(&el);
                    self.forget_place();
                    self.chose_all.set(chosen);
                    activate(pid, job)?;
                    if unsafe { el.SetFocus() }.is_err() {
                        let (x, y) = self.center(&el, id)?;
                        self.deliver_click(x, y, Some(pid), false, 1, false, job)?;
                    }
                    job.sleep(30.0)?;
                } else if let Some(t) = target {
                    activate(t.pid, job)?;
                }
                hands::wait(job)?;
                self.refuse_secure(self.focused_element().as_ref().map(|(_, x)| x))?;
                let expected = target.as_ref().map(|t| t.pid);
                may_send(expected, 0, 0)?;
                let was = self.before_writing(a["replaces"].as_str(), a["after"].as_str(), true, job)?;
                may_send(expected, 0, 0)?;
                type_text(text, expected, job)?;
                self.forget_place();
                if let Some(was) = was {
                    *reads = self.after_writing(was, text, job)?;
                }
                Ok(None)
            }
            "key" => {
                let Some(combo) = a["keys"].as_str().or(a["key"].as_str()) else { return say("key needs keys like \"ctrl+s\"") };
                let (vk, mods) = parse_combo(combo)?;
                if let Some(t) = target {
                    activate(t.pid, job)?;
                }
                hands::wait(job)?;
                let times = num(&a["repeat"]).unwrap_or(1.0).clamp(1.0, 20.0) as usize;
                if self.picked.borrow().is_some() && erases(combo) {
                    may_send(target.as_ref().map(|t| t.pid), 0, 0)?;
                    self.before_writing(a["replaces"].as_str(), None, false, job)?;
                }
                if selects_all(combo) {
                    self.chose_all.set(true);
                } else {
                    self.forget_place();
                }
                for _ in 0..times {
                    job.check()?;
                    press_key(vk, &mods, target.as_ref().map(|t| t.pid))?;
                }
                Ok(None)
            }
            "scroll" => {
                let dy = num(&a["dy"]).unwrap_or(0.0) as i32;
                let dx = num(&a["dx"]).unwrap_or(0.0) as i32;
                if dy == 0 && dx == 0 {
                    return say("scroll needs dy (lines, + is down) or dx");
                }
                let mut at = point();
                let mut pid = at.and_then(|(x, y)| process_at(x, y)).or(target.as_ref().map(|t| t.pid));
                if let Some(id) = id {
                    let (el, owner) = self.element(id)?;
                    if let Some((c, attrs)) = self.fresh(&el) {
                        if matches!(attrs.role.as_str(), "AXSlider" | "AXIncrementor") {
                            if let Ok(p) = unsafe { c.GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId) } {
                                let lines = if dy != 0 { dy } else { dx };
                                let up = if dy != 0 { dy < 0 } else { dx > 0 };
                                let (now, step) = unsafe { (p.CurrentValue().unwrap_or(0.0), p.CurrentSmallChange().unwrap_or(1.0)) };
                                let by = step * f64::from(lines.abs().min(20)) * if up { 1.0 } else { -1.0 };
                                if unsafe { p.SetValue(now + by) }.is_ok() {
                                    self.note_click("ax", Some(owner));
                                    return Ok(None);
                                }
                            }
                        }
                    }
                    at = Some(self.center(&el, id)?);
                    pid = Some(owner);
                }
                let pid = pid.or(Some(foreground_pid()));
                if let Some(p) = pid {
                    activate(p, job)?;
                    if at.is_none() {
                        if let Some(w) = windows_of(p).first() {
                            let r = frame_of_window(w.hwnd);
                            let s = scale();
                            at = Some((f64::from(r.left + r.right) / 2.0 / s, f64::from(r.top + r.bottom) / 2.0 / s));
                        }
                    }
                }
                let Some((x, y)) = at else { return say("There is no window to scroll.") };
                if pid.is_some_and(|p| !shows_at(x, y, p)) {
                    return say("Another app's window is over that spot. Nothing was scrolled.");
                }
                hands::wait(job)?;
                deliver_scroll(x, y, dy, dx, self.needs_real(pid, real))?;
                self.note_click(if self.needs_real(pid, real) { "warp" } else { "pid" }, pid);
                Ok(None)
            }
            "menu" => {
                let path: Vec<String> = match &a["path"] {
                    Value::Array(v) => v.iter().filter_map(|p| p.as_str().map(str::to_string)).collect(),
                    Value::String(s) => s.split('>').map(|p| p.trim().to_string()).collect(),
                    _ => Vec::new(),
                };
                let Some(t) = target.clone() else { return say("menu needs the app (set app on the batch)") };
                activate(t.pid, job)?;
                self.menu_press(&t, &path)?;
                Ok(None)
            }
            "focus_app" => {
                let name = a["app"].as_str().map(str::to_string).or(target.as_ref().map(|t| t.name.clone()));
                let t = find_app(name.as_deref())?;
                self.forget_place();
                activate(t.pid, job)?;
                *target = Some(t);
                Ok(None)
            }
            "open_app" => {
                let Some(name) = a["app"].as_str().map(str::to_string).or(target.as_ref().map(|t| t.name.clone())) else { return say("open_app needs app") };
                self.forget_place();
                *target = Some(open_app(&name, job)?);
                Ok(None)
            }
            "wait_for" => {
                let timeout = num(&a["timeout_ms"]).unwrap_or(3000.0).clamp(50.0, 15000.0);
                let gone = a["gone"].as_bool().unwrap_or(false);
                let end = Instant::now() + Duration::from_secs_f64(timeout / 1000.0);
                loop {
                    job.check()?;
                    if let Some(id) = id {
                        let (el, _) = self.element(id)?;
                        let exists = self.fresh(&el).is_some_and(|(_, x)| x.frame.is_some_and(|f| f.w > 0.0 && f.h > 0.0));
                        if exists != gone {
                            return Ok(None);
                        }
                    } else if let (Some(label), Some(t)) = (a["label"].as_str(), target.as_ref()) {
                        let hit = self.find_by_label(t, label, a["role"].as_str());
                        if hit.is_some() != gone {
                            return Ok(hit.map(|h| format!("found {label}: {h}")));
                        }
                    } else {
                        return say("wait_for needs id or label (and the batch's app)");
                    }
                    if Instant::now() > end {
                        return say(format!("Waited {} ms: {}.", timeout as i64, if gone { "still there" } else { "not there yet" }));
                    }
                    job.sleep(50.0)?;
                }
            }
            "wait" => {
                job.sleep(num(&a["ms"]).unwrap_or(300.0).clamp(0.0, 10000.0))?;
                Ok(None)
            }
            other => say(format!("Unknown action \"{other}\". Use click, double_click, right_click, drag, type, key, scroll, menu, focus_app, open_app, wait_for, wait.")),
        }
    }

    fn run_batch(&self, req: &Value, job: &Job) -> R<Value> {
        let list = req["actions"].as_array().cloned().unwrap_or_default();
        if list.is_empty() {
            return say("act needs actions: [{\"do\": \"click\", \"id\": \"e3\"}, ...]");
        }
        if list.len() > 30 {
            return say("At most 30 actions per batch.");
        }
        if list.iter().any(|a| a["secure"].as_bool() == Some(true)) {
            return self.secure_batch(&list, req["app"].as_str(), job);
        }
        if req["privateForm"].is_object() {
            return self.fill_fields(&list, &req["privateForm"], req["app"].as_str(), job);
        }
        // Filling reads the page itself afterwards: nothing to compare, nothing to tell.
        let quiet = req["snapshot"].as_str() == Some("none");
        // A named app that is not there must never silently become the one in front.
        let mut target = match req["app"].as_str() {
            Some(name) if list[0]["do"].as_str() == Some("open_app") => find_app(Some(name)).ok(),
            Some(name) => Some(find_app(Some(name))?),
            None => None,
        };
        self.clicks.borrow_mut().clear();
        self.drags.borrow_mut().clear();
        self.written.borrow_mut().clear();
        *self.warp_apps.borrow_mut() = req["warp_apps"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_lowercase)).collect()).unwrap_or_default();
        let mut before = target.as_ref().and_then(|t| self.last_tree.borrow().get(&t.pid).cloned());
        if before.is_none() && !quiet {
            if let Some(t) = &target {
                before = self.snapshot(t, None, tree_options(req), None).ok();
            }
        }
        let mut done = 0;
        let mut failure = None;
        let mut notes: Vec<String> = Vec::new();
        let mut typed: Vec<Value> = Vec::new();
        // Every x,y was picked before the first step ran.
        self.know_places(&list, num(&req["batch"]));
        for (i, a) in list.iter().enumerate() {
            job.check()?;
            let mut reads = None;
            match self.run_action(a, &mut target, &mut reads, job) {
                Ok(note) => {
                    typed.extend(reads.map(|r| json!({"index": i, "reads": clip(&r, 200)})));
                    notes.extend(note);
                    let drags = self.drags.borrow();
                    if let Some(drag) = drags.last().filter(|d| d["interrupted"].as_bool() == Some(true)) {
                        return Ok(json!({"done": done, "total": list.len(), "interrupted": true, "drag": drag, "drags": *drags,
                            "failed": {"index": done, "error": "Paused because you used the mouse or keyboard. Say go to continue."}}));
                    }
                    drop(drags);
                    done += 1;
                    if i + 1 < list.len() {
                        job.sleep(num(&req["gap_ms"]).unwrap_or(40.0))?;
                    }
                }
                Err(Fail::Aborted) => return Err(Fail::Aborted),
                Err(stop) => {
                    let mut told = stop.told();
                    told["index"] = json!(i);
                    failure = Some(told);
                    break;
                }
            }
        }
        if quiet {
            let mut out = json!({"done": done, "total": list.len()});
            if let Some(f) = failure {
                out["failed"] = f;
            }
            return Ok(out);
        }
        // The pixels were waited for already.
        let watched = list.last().is_some_and(|a| a["pixels"].as_bool() == Some(true)) && self.clicks.borrow().last().is_some_and(|c| !c["pixels"].is_null());
        let settled = Instant::now() + Duration::from_secs_f64(if watched { 0.0 } else { num(&req["settle_ms"]).unwrap_or(150.0).clamp(0.0, 2000.0) / 1000.0 });
        // A look at once: most apps have answered by then. Typed words get the whole time, an app may still correct them.
        // Nothing to compare with: the whole time too.
        let known = target.as_ref().is_some_and(|t| before.as_ref().is_some_and(|b| b.pid == t.pid));
        let left = || settled.saturating_duration_since(Instant::now()).as_secs_f64() * 1000.0;
        job.sleep(if known && self.written.borrow().is_empty() { left().min(30.0) } else { left() })?;
        for reads in self.last_look() {
            let reads = clip(&reads, 200);
            if !typed.iter().any(|t| t["reads"] == json!(reads)) {
                typed.push(json!({"reads": reads}));
            }
        }
        let mut changes = String::new();
        let mut focused = Value::Null;
        let mut app_out = Value::Null;
        if let Some(t) = target.clone().or_else(|| find_app(None).ok()) {
            let same = before.as_ref().filter(|b| b.pid == t.pid);
            while let Ok(after) = self.snapshot(&t, None, tree_options(req), None) {
                let delta = diff(same, &after);
                if left() > 0.0 && (delta == NOTHING_CHANGED || delta.starts_with("Focus: ")) {
                    job.sleep(left().min(25.0))?;
                    continue;
                }
                changes = if req["tree"].as_bool() == Some(true) { render(&after) } else { delta };
                focused = json!(after.focused_id);
                break;
            }
            app_out = app_info(&t);
        }
        let mut out = json!({"done": done, "total": list.len(), "changes": changes, "focused": focused, "app": app_out});
        if let Some(f) = failure {
            out["failed"] = f;
        }
        if !notes.is_empty() {
            out["notes"] = json!(notes);
        }
        if !typed.is_empty() {
            out["typed"] = Value::Array(typed);
        }
        if let Some(drag) = self.drags.borrow().last() {
            out["drag"] = drag.clone();
            out["drags"] = Value::Array(self.drags.borrow().clone());
        }
        if !self.clicks.borrow().is_empty() {
            out["clicks"] = Value::Array(self.clicks.borrow().clone());
        }
        Ok(out)
    }
}

// ------------------------------------------------------------------ input

fn process_at(x: f64, y: f64) -> Option<u32> {
    unsafe {
        let hwnd = WindowFromPoint(to_screen(x, y));
        if hwnd.is_invalid() {
            return None;
        }
        // The app is the whole window's, whichever process draws this part of it.
        let pid = owner_of(GetAncestor(hwnd, GA_ROOT));
        (pid != 0 && !is_helm(pid)).then_some(pid)
    }
}

/// Asks another app's text box something. None when it does not answer in time.
fn ask_box(hwnd: HWND, msg: u32, w: usize, l: isize) -> Option<usize> {
    let mut answer = 0usize;
    let ok = unsafe { SendMessageTimeoutW(hwnd, msg, WPARAM(w), LPARAM(l), SMTO_ABORTIFHUNG, 1000, Some(&mut answer)) };
    (ok.0 != 0).then_some(answer)
}

/// `choose_words` for the standard Windows text box (classic Notepad, most older programs): on a real desktop its words
/// could not be chosen through UI Automation, but it answers the messages every such box knows.
fn choose_in_box(hwnd: HWND, words: &str, after: bool) -> R<()> {
    const EM_SETSEL: u32 = 0x00B1;
    const EM_SCROLLCARET: u32 = 0x00B7;
    let no = || Fail::Say("CANNOT_SELECT".into());
    let chosen = || text::box_selection(hwnd);
    let text = text::box_text(hwnd).ok_or_else(no)?;
    let (from, to) = chosen().ok_or_else(no)?;
    let picked = text.get(from..to).map(String::from_utf16_lossy).unwrap_or_default();
    if !after && plain(&picked) == plain(words) {
        return Ok(());
    }
    let Some((start, end)) = find_words(&text, from, words) else {
        return Err(Fail::There("NOT_THERE", if plain(&picked).is_empty() { line_at(&text, from) } else { picked }));
    };
    let start = if after { end } else { start };
    ask_box(hwnd, EM_SETSEL, start, end as isize).ok_or_else(no)?;
    // The box says itself what is selected now: only then do keys go out.
    if chosen() != Some((start, end)) {
        return Err(no());
    }
    let _ = ask_box(hwnd, EM_SCROLLCARET, 0, 0);
    Ok(())
}

/// Is that app's window the one on top at this spot (or a menu or list it opened there)?
fn shows_at(x: f64, y: f64, pid: u32) -> bool {
    shows(to_screen(x, y), pid)
}

fn shows(p: POINT, pid: u32) -> bool {
    unsafe {
        let hwnd = WindowFromPoint(p);
        !hwnd.is_invalid() && (process_of(hwnd) == pid || [GA_ROOT, GA_ROOTOWNER].into_iter().any(|a| owner_of(GetAncestor(hwnd, a)) == pid))
    }
}

/// The last look before a key goes out: it goes to whatever has the keyboard, never to "the app we meant".
fn may_send(expected: Option<u32>, sent: usize, total: usize) -> R<()> {
    if expected.is_none() || stays_behind() {
        return Ok(());
    }
    keys_stopped(foreground_pid(), expected, sent, total).map_or(Ok(()), |why| Err(Fail::NotInFront(why)))
}

/// Tests that must not take the keyboard from anyone.
fn stays_behind() -> bool {
    std::env::var("HELM_COMPUTER_NO_ACTIVATE").as_deref() == Ok("1")
}

fn send_keys(inputs: &[INPUT]) -> R<()> {
    let taken = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) } as usize;
    if taken == inputs.len() {
        Ok(())
    } else {
        say("Windows did not take the keys (the screen may be locked or asking for permission). Check the app before continuing.")
    }
}

/// The deepest window at a screen point, and the point in that window's own coordinates.
fn window_at(p: POINT) -> Option<(HWND, POINT)> {
    unsafe {
        let mut hwnd = WindowFromPoint(p);
        if hwnd.is_invalid() {
            return None;
        }
        let mut local = p;
        let _ = ScreenToClient(hwnd, &mut local);
        loop {
            let child = RealChildWindowFromPoint(hwnd, local);
            if child.is_invalid() || child == hwnd {
                break;
            }
            hwnd = child;
            local = p;
            let _ = ScreenToClient(hwnd, &mut local);
        }
        Some((hwnd, local))
    }
}

fn long_pair(x: i32, y: i32) -> isize {
    (((y as u32 & 0xFFFF) << 16) | (x as u32 & 0xFFFF)) as isize
}

/// A click as window messages to that window only: the system pointer stays where it is.
fn post_click(x: f64, y: f64, right: bool, count: usize) -> R<()> {
    let p = to_screen(x, y);
    let Some((hwnd, local)) = window_at(p) else { return say("There is no app window at that point.") };
    let at = LPARAM(long_pair(local.x, local.y));
    let (down, up, dbl, held) = if right { (WM_RBUTTONDOWN, WM_RBUTTONUP, WM_RBUTTONDBLCLK, MK_RBUTTON) } else { (WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK, MK_LBUTTON) };
    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_MOUSEMOVE, WPARAM(0), at);
        std::thread::sleep(Duration::from_millis(8));
        for i in 0..count.max(1) {
            let _ = PostMessageW(Some(hwnd), if i == 0 { down } else { dbl }, WPARAM(held), at);
            std::thread::sleep(Duration::from_millis(12));
            let _ = PostMessageW(Some(hwnd), up, WPARAM(0), at);
            if i + 1 < count {
                std::thread::sleep(Duration::from_millis(30));
            }
        }
    }
    Ok(())
}

fn mouse_input(flags: MOUSE_EVENT_FLAGS, data: i32) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: MARK } } }
}

/// The system pointer, moved by an event of Helm's own: a plain "set position" would look like the person's hand.
fn point_to(p: POINT) {
    let all = unsafe { (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN)) };
    let (dx, dy) = over_all_displays((p.x, p.y), all);
    let mut input = mouse_input(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_MOVE_NOCOALESCE, 0);
    input.Anonymous.mi.dx = dx;
    input.Anonymous.mi.dy = dy;
    unsafe {
        SendInput(&[input], size_of::<INPUT>() as i32);
    }
}

/// Last resort: real events at that point, with the person's pointer put straight back (`back` says no when they have
/// taken it themselves by then).
fn with_pointer_at<T>(p: POINT, post: impl FnOnce() -> R<T>, back: impl FnOnce() -> bool) -> R<T> {
    if std::env::var("HELM_COMPUTER_NO_WARP").as_deref() == Ok("1") {
        return say("real_mouse is switched off here.");
    }
    let mut home = POINT::default();
    let _ = unsafe { GetCursorPos(&mut home) };
    point_to(p);
    let done = post();
    if back() {
        point_to(home);
    }
    done
}

fn real_click(x: f64, y: f64, right: bool, count: usize) -> R<()> {
    let (down, up) = if right { (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP) } else { (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP) };
    with_pointer_at(to_screen(x, y), || {
        let mut inputs = Vec::new();
        for _ in 0..count.max(1) {
            inputs.push(mouse_input(down, 0));
            inputs.push(mouse_input(up, 0));
        }
        unsafe {
            SendInput(&inputs, size_of::<INPUT>() as i32);
        }
        Ok(())
    }, || true)
}

fn deliver_scroll(x: f64, y: f64, dy: i32, dx: i32, real: bool) -> R<()> {
    let p = to_screen(x, y);
    let delta = WHEEL_DELTA as i32;
    if real {
        return with_pointer_at(p, || {
            let mut inputs = Vec::new();
            if dy != 0 {
                inputs.push(mouse_input(MOUSEEVENTF_WHEEL, -dy * delta));
            }
            if dx != 0 {
                inputs.push(mouse_input(MOUSEEVENTF_HWHEEL, dx * delta));
            }
            unsafe {
                SendInput(&inputs, size_of::<INPUT>() as i32);
            }
            Ok(())
        }, || true);
    }
    let Some((hwnd, _)) = window_at(p) else { return say("There is no app window at that point.") };
    // A wheel message carries screen coordinates.
    let at = LPARAM(long_pair(p.x, p.y));
    let wheel = |amount: i32| WPARAM((((amount as u32) & 0xFFFF) << 16) as usize);
    unsafe {
        if dy != 0 {
            let _ = PostMessageW(Some(hwnd), WM_MOUSEWHEEL, wheel(-dy * delta), at);
        }
        if dx != 0 {
            let _ = PostMessageW(Some(hwnd), WM_MOUSEHWHEEL, wheel(dx * delta), at);
        }
    }
    Ok(())
}

fn named_key(name: &str) -> Option<VIRTUAL_KEY> {
    Some(match name {
        "return" | "enter" => VK_RETURN,
        "tab" => VK_TAB,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" | "forwarddelete" => VK_DELETE,
        "escape" | "esc" => VK_ESCAPE,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "down" => VK_DOWN,
        "up" => VK_UP,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" => VK_PRIOR,
        "pagedown" => VK_NEXT,
        "f1" => VK_F1,
        "f2" => VK_F2,
        "f3" => VK_F3,
        "f4" => VK_F4,
        "f5" => VK_F5,
        "f6" => VK_F6,
        "f7" => VK_F7,
        "f8" => VK_F8,
        "f9" => VK_F9,
        "f10" => VK_F10,
        "f11" => VK_F11,
        "f12" => VK_F12,
        _ => return None,
    })
}

/// "ctrl+s", "cmd+s" (Cmd means Ctrl here), "win+r".
fn parse_combo(combo: &str) -> R<(VIRTUAL_KEY, Vec<VIRTUAL_KEY>)> {
    let lower = combo.to_lowercase().replace(' ', "");
    let parts: Vec<&str> = lower.split('+').collect();
    let key_name = parts.last().copied().unwrap_or("");
    if key_name.is_empty() {
        return say("key needs keys like \"ctrl+s\" or \"enter\"");
    }
    let mut mods = Vec::new();
    for m in &parts[..parts.len() - 1] {
        mods.push(match *m {
            "cmd" | "command" | "⌘" | "ctrl" | "control" | "⌃" => VK_CONTROL,
            "shift" | "⇧" => VK_SHIFT,
            "option" | "opt" | "alt" | "⌥" => VK_MENU,
            "win" | "windows" | "meta" | "super" => VK_LWIN,
            other => return say(format!("Unknown modifier \"{other}\" in \"{combo}\" (use ctrl, shift, alt, win).")),
        });
    }
    if let Some(vk) = named_key(key_name) {
        return Ok((vk, mods));
    }
    let mut chars = key_name.encode_utf16();
    if let (Some(unit), None) = (chars.next(), chars.next()) {
        let scan = unsafe { VkKeyScanW(unit) };
        if scan != -1 {
            return Ok((VIRTUAL_KEY((scan as u16) & 0xFF), mods));
        }
    }
    say(format!("Unknown key \"{key_name}\" in \"{combo}\"."))
}

fn key_input(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: MARK } } }
}

fn press_key(vk: VIRTUAL_KEY, mods: &[VIRTUAL_KEY], expected: Option<u32>) -> R<()> {
    may_send(expected, 0, 0)?;
    if vk == VK_ESCAPE {
        // Tell Helm first: this Escape is ours, not the user's Stop.
        write_line(&json!({"event": "esc"}));
        std::thread::sleep(Duration::from_millis(40));
        may_send(expected, 0, 0)?;
    }
    let mut inputs: Vec<INPUT> = mods.iter().map(|m| key_input(*m, 0, KEYBD_EVENT_FLAGS(0))).collect();
    inputs.push(key_input(vk, 0, KEYBD_EVENT_FLAGS(0)));
    inputs.push(key_input(vk, 0, KEYEVENTF_KEYUP));
    inputs.extend(mods.iter().rev().map(|m| key_input(*m, 0, KEYEVENTF_KEYUP)));
    send_keys(&inputs)
}

fn type_text(text: &str, expected: Option<u32>, job: &Job) -> R<()> {
    let total = text.chars().count();
    for (n, ch) in text.chars().enumerate() {
        job.check()?;
        // Before every letter: another window can take the keyboard at any moment.
        may_send(expected, n, total)?;
        if ch == '\n' || ch == '\r' {
            press_key(VK_RETURN, &[], None)?;
        } else if ch == '\t' {
            press_key(VK_TAB, &[], None)?;
        } else {
            let mut buf = [0u16; 2];
            let mut inputs = Vec::new();
            for unit in ch.encode_utf16(&mut buf) {
                inputs.push(key_input(VIRTUAL_KEY(0), *unit, KEYEVENTF_UNICODE));
                inputs.push(key_input(VIRTUAL_KEY(0), *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
            }
            send_keys(&inputs)?;
        }
        if (n + 1) % 40 == 0 {
            std::thread::sleep(Duration::from_millis(4));
        }
    }
    Ok(())
}

/// Asks Windows to give this window the keyboard. It often says no, so the caller looks who has it.
fn raise(hwnd: HWND, again: bool) {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        // An app that shows a dialog takes the keyboard there, not in the window behind it.
        let popup = GetLastActivePopup(hwnd);
        let hwnd = if !popup.is_invalid() && IsWindowVisible(popup).as_bool() { popup } else { hwnd };
        if again {
            // Windows listens to the program that made the last input. This one moves and presses nothing.
            SendInput(&[mouse_input(MOUSE_EVENT_FLAGS(0), 0)], size_of::<INPUT>() as i32);
        }
        // Windows only lets the thread that has the keyboard hand it on.
        let front = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let mine = GetCurrentThreadId();
        let attached = front != 0 && front != mine && AttachThreadInput(mine, front, true).as_bool();
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
        if attached {
            let _ = AttachThreadInput(mine, front, false);
        }
    }
}

/// Brings the app to the front. Ok only when it really has the keyboard: every click and key after this relies on it.
fn activate(pid: u32, job: &Job) -> R<()> {
    if stays_behind() || foreground_pid() == pid {
        return Ok(());
    }
    hands::wait(job)?;
    let wins = windows_of(pid);
    let Some(win) = wins.first() else { return say("That app is not running any more.") };
    let refused = || Err(Fail::NotInFront(not_in_front(&app_ref(pid, &win.title, win.store).name)));
    // Store apps still starting, not told apart yet: raising one of them would be a guess.
    if win.store && wins.len() > 1 && process_of(win.hwnd) == pid {
        return refused();
    }
    for again in [false, true] {
        raise(win.hwnd, again);
        let end = Instant::now() + Duration::from_millis(750);
        while Instant::now() < end {
            if foreground_pid() == pid {
                return job.sleep(30.0);
            }
            job.sleep(15.0)?;
        }
    }
    refused()
}

fn shell_open(target: &str) -> bool {
    let file = HSTRING::from(target);
    let done = unsafe { ShellExecuteW(None, w!("open"), PCWSTR(file.as_ptr()), None, None, SW_SHOWNORMAL) };
    (done.0 as isize) > 32
}

/// An app by the name people use: running already, a program name ("notepad"), a built-in app's everyday name
/// ("Calculator"), or a Start menu / desktop shortcut ("Roblox" -> "Roblox Player.lnk").
fn open_app(name: &str, job: &Job) -> R<AppRef> {
    if let Ok(a) = find_app(Some(name)) {
        activate(a.pid, job)?;
        return Ok(a);
    }
    let before: HashSet<u32> = top_windows().iter().map(|w| w.pid).collect();
    let launched = shell_open(name)
        || crate::app_names::alias(name).is_some_and(shell_open)
        || crate::app_names::pick_shortcut(name, &crate::app_names::shortcuts_in(&crate::app_names::start_menu_roots(|k| std::env::var(k).ok()))).is_some_and(|p| shell_open(&p.to_string_lossy()));
    if !launched {
        return say(format!("Could not find an app called \"{name}\": it is not open, and the Start menu has no app by that name."));
    }
    // A shortcut's program often has another name ("Roblox" runs RobloxPlayerBeta): a new window in front counts too.
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if let Ok(a) = find_app(Some(name)) {
            if !windows_of(a.pid).is_empty() {
                return Ok(a);
            }
        }
        let front = foreground_pid();
        if front != 0 && front != std::process::id() && !before.contains(&front) && !windows_of(front).is_empty() {
            if let Ok(a) = find_app(Some(&front.to_string())) {
                return Ok(a);
            }
        }
        job.sleep(50.0)?;
    }
    say(format!("{name} did not open."))
}

// ------------------------------------------------------------------ screenshots

/// The displays: the main one first, then from left to right. (where it is, without the taskbar)
fn displays() -> Vec<(RECT, RECT)> {
    unsafe extern "system" fn add(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        let out = unsafe { &mut *(list.0 as *mut Vec<(bool, RECT, RECT)>) };
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(m, &mut info) }.as_bool() {
            out.push((info.dwFlags & 1 != 0, info.rcMonitor, info.rcWork));
        }
        true.into()
    }
    let mut out: Vec<(bool, RECT, RECT)> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(add), LPARAM(&mut out as *mut Vec<(bool, RECT, RECT)> as isize));
    }
    out.sort_by_key(|(main, r, _)| (!main, r.left, r.top));
    out.into_iter().map(|(_, r, work)| (r, work)).collect()
}

/// The display to look at: the one asked for, else the one with the window the person is working in, else the main one.
fn display_for(asked: Option<f64>) -> R<RECT> {
    let all = displays();
    if let Some(n) = asked {
        return all.get(n.max(0.0) as usize).map(|d| d.0).map_or_else(|| say(format!("There is no display {n}. There are {}: 0 is the main one.", all.len())), Ok);
    }
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    if let Some(w) = top_windows().iter().find(|w| !is_helm(w.pid) && !unsafe { IsIconic(w.hwnd) }.as_bool()) {
        if unsafe { GetMonitorInfoW(MonitorFromWindow(w.hwnd, MONITOR_DEFAULTTONEAREST), &mut info) }.as_bool() {
            return Ok(info.rcMonitor);
        }
    }
    all.first().map(|d| d.0).map_or_else(|| say("No screen found."), Ok)
}

/// A window even when it is behind others, or an area of the screen, and where that is.
fn capture(hwnd: Option<HWND>, area: RECT) -> R<Picture> {
    unsafe {
        // Windows draws a window with its invisible borders: photographed whole, then cut to what can be seen.
        let mut all = area;
        if let Some(h) = hwnd {
            let _ = GetWindowRect(h, &mut all);
        }
        let (w, h) = (all.right - all.left, all.bottom - all.top);
        if w <= 0 || h <= 0 || area.right <= area.left || area.bottom <= area.top {
            return say("That window has no size to photograph.");
        }
        let screen = GetDC(None);
        let dc = CreateCompatibleDC(Some(screen));
        let info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() }, ..Default::default() };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0);
        let Ok(dib) = dib else {
            let _ = DeleteDC(dc);
            ReleaseDC(None, screen);
            return say("Could not take the screenshot.");
        };
        let old = SelectObject(dc, dib.into());
        let mut ok = false;
        if let Some(h_win) = hwnd {
            ok = PrintWindow(h_win, dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
        }
        if !ok {
            ok = BitBlt(dc, 0, 0, w, h, Some(screen), all.left, all.top, SRCCOPY | CAPTUREBLT).is_ok();
        }
        let bytes = (w as usize) * (h as usize) * 4;
        let picture = ok.then(|| Picture { bytes: std::slice::from_raw_parts(bits as *const u8, bytes).to_vec(), width: w as usize, height: h as usize });
        SelectObject(dc, old);
        let _ = DeleteObject(dib.into());
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        let seen = Rect { x: f64::from(area.left - all.left), y: f64::from(area.top - all.top), w: f64::from(area.right - area.left), h: f64::from(area.bottom - area.top) };
        picture.and_then(|p| if seen.w as usize == p.width && seen.h as usize == p.height { Some(p) } else { p.crop(seen) }).map_or_else(|| say("Could not take the screenshot."), Ok)
    }
}

/// Box-filtered down to the target size, as RGB.
fn downscale(c: &Picture, w: usize, h: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(w * h * 3);
    for ty in 0..h {
        let y0 = ty * c.height / h;
        let y1 = ((ty + 1) * c.height / h).max(y0 + 1).min(c.height);
        for tx in 0..w {
            let x0 = tx * c.width / w;
            let x1 = ((tx + 1) * c.width / w).max(x0 + 1).min(c.width);
            let (mut b, mut g, mut r, mut n) = (0u32, 0u32, 0u32, 0u32);
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let at = (sy * c.width + sx) * 4;
                    b += u32::from(c.bytes[at]);
                    g += u32::from(c.bytes[at + 1]);
                    r += u32::from(c.bytes[at + 2]);
                    n += 1;
                }
            }
            out.extend_from_slice(&[(r / n) as u8, (g / n) as u8, (b / n) as u8]);
        }
    }
    out
}

impl Ui {
    fn take_shot(&self, req: &Value, job: &Job) -> R<Value> {
        let Some(path) = req["out"].as_str().filter(|o| !o.is_empty()) else { return say("shot needs out (a file path)") };
        let max_side = num(&req["max"]).unwrap_or(1280.0).clamp(320.0, 2560.0);
        let quality = num(&req["quality"]).unwrap_or(0.7).clamp(0.3, 0.95);
        let whole = req["screen"].as_bool().unwrap_or(false);
        let app = if whole { None } else { Some(find_app(req["app"].as_str())?) };
        let mut label = "Screen".to_string();
        let hwnd: Option<HWND> = match &app {
            None => None,
            Some(a) => {
                let wins = windows_of(a.pid);
                let q = req["window"].as_str().map(str::to_lowercase);
                let pick = q.and_then(|q| wins.iter().find(|w| w.title.to_lowercase().contains(&q)).cloned()).or_else(|| wins.first().cloned());
                let Some(w) = pick else { return say(format!("{} has no window on screen to photograph.", a.name)) };
                label = format!("{} · {}", a.name, w.title);
                Some(w.hwnd)
            }
        };
        job.check()?;
        let area = match hwnd {
            Some(h) => frame_of_window(h),
            None => display_for(num(&req["display"]))?,
        };
        let shot = capture(hwnd, area)?;
        let ratio = (max_side / shot.width.max(shot.height) as f64).min(1.0);
        let w = ((shot.width as f64 * ratio).round() as usize).max(1);
        let h = ((shot.height as f64 * ratio).round() as usize).max(1);
        let rgb = downscale(&shot, w, h);
        job.check()?;
        if let Some(dir) = std::path::Path::new(path).parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let encoder = jpeg_encoder::Encoder::new_file(path, (quality * 100.0).round() as u8).map_err(|_| Fail::Say("Could not save the screenshot.".into()))?;
        encoder.encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb).map_err(|_| Fail::Say("Could not save the screenshot.".into()))?;
        let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let mut out = json!({"path": path, "width": w, "height": h, "bytes": bytes, "label": label});
        // Where the picture was taken, in the same points clicks use: an x,y the AI aims in it lands there (shot-map.ts).
        let frame = logical(area);
        out["frame"] = json!([frame.x, frame.y, frame.w, frame.h]);
        if req["paper"].as_bool() == Some(true) {
            if let Some(p) = crate::computer_paper::Paper::new(&shot).find((160.0 / ratio, 120.0 / ratio)) {
                out["paper"] = json!([p.x * ratio, p.y * ratio, p.w * ratio, p.h * ratio]);
            }
        }
        if let Some(h) = hwnd {
            out["window"] = json!(h.0 as isize as i64);
            // A click aimed at this picture may be compared with it.
            let mut seen = self.pictures.borrow_mut();
            let number = seen.last().map_or(1, |p| p.number + 1);
            if seen.len() > 1 {
                seen.remove(0);
            }
            seen.push(Rc::new(SeenPicture { number, window: h, picture: shot, frame, at: Instant::now() }));
            out["picture"] = json!(number);
        }
        if let Some(a) = &app {
            out["app"] = app_info(a);
        }
        Ok(out)
    }
}

/// Where a photographed window is now (`gone` when it closed), so a click follows a window that moved.
fn window_now(req: &Value) -> Value {
    let Some(id) = req["window"].as_i64() else { return json!({"gone": true}) };
    let hwnd = HWND(id as isize as *mut core::ffi::c_void);
    if !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        return json!({"gone": true});
    }
    let r = rect_of(hwnd);
    json!({"frame": [r.x, r.y, r.w, r.h]})
}

// ------------------------------------------------------------------ the loop

fn perms() -> Value {
    json!({"accessibility": true, "screenRecording": true, "pid": std::process::id(), "bundleId": "", "version": HELPER_VERSION, "capabilities": capabilities(), "responsible": "self"})
}

fn handle(ui: &Ui, req: &Value, job: &Job) -> R<Value> {
    match req["cmd"].as_str().unwrap_or("") {
        "ping" => Ok(json!({"pong": true, "version": HELPER_VERSION, "scale": scale(), "capabilities": capabilities()})),
        "perms" | "request" => Ok(perms()),
        "apps" => Ok(list_apps()),
        "app" => {
            let a = find_app(req["app"].as_str())?;
            let mut info = app_info(&a);
            info["active"] = json!(foreground_pid() == a.pid);
            Ok(info)
        }
        "tree" => ui.read_tree(req),
        "resolve" => ui.resolve_targets(req),
        "act" => ui.run_batch(req, job),
        "shot" => ui.take_shot(req, job),
        "control" => hands::control(req),
        "spots" => Ok(json!({"batch": ui.remember(req["points"].as_array().map_or(&[][..], Vec::as_slice))})),
        "paper" => ui.paper(req),
        "screens" => Ok(json!({"screens": displays().into_iter().map(|(_, work)| logical(work)).map(|r| [r.x, r.y, r.w, r.h]).collect::<Vec<_>>()})),
        "outline" => ui.outline(req, job),
        "reveal" => ui.reveal(req, job),
        "go" => ui.go(req, job),
        "appSettings" => ui.app_settings(req, job),
        "appSearch" => ui.app_search(req, job),
        "panels" => Ok(find::panels()),
        "openPanel" => ui.open_panel(req, job),
        "windows" => Ok(window_frames(req["app"].as_str().unwrap_or(""))),
        "window" => Ok(window_now(req)),
        other => say(format!("Unknown command \"{other}\".")),
    }
}

fn work(queue: mpsc::Receiver<(Value, usize)>) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let ui = match Ui::new() {
        Ok(ui) => ui,
        Err(e) => {
            write_line(&json!({"event": "fatal", "error": format!("Helm Computer could not start ({e}).")}));
            std::process::exit(1);
        }
    };
    for (req, generation) in queue {
        let id = req["id"].clone();
        let job = Job { generation };
        let start = Instant::now();
        let ms = || (start.elapsed().as_secs_f64() * 10000.0).round() / 10.0;
        if job.aborted() {
            write_line(&json!({"id": id, "ok": false, "error": "Stopped (Esc).", "aborted": true}));
            continue;
        }
        match handle(&ui, &req, &job) {
            Ok(result) => write_line(&json!({"id": id, "ok": true, "result": result, "ms": ms()})),
            Err(stop) => {
                let mut told = stop.told();
                told["id"] = id;
                told["ok"] = json!(false);
                told["ms"] = json!(ms());
                write_line(&told);
            }
        }
    }
}

pub fn serve() -> i32 {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let (send, queue) = mpsc::channel::<(Value, usize)>();
    let worker = std::thread::Builder::new().stack_size(8 * 1024 * 1024).spawn(move || work(queue)).expect("worker thread");
    write_line(&json!({"event": "ready", "pid": std::process::id(), "version": HELPER_VERSION, "scale": scale(), "capabilities": capabilities()}));
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let generation = ABORT_GEN.load(Ordering::SeqCst);
        let req = serde_json::from_str::<Value>(&line).ok().filter(Value::is_object);
        let Some(req) = req else {
            write_line(&json!({"id": null, "ok": false, "error": "Bad request line (JSON object expected)."}));
            continue;
        };
        if req["cmd"].as_str() == Some("abort") {
            ABORT_GEN.fetch_add(1, Ordering::SeqCst);
            write_line(&json!({"id": req["id"], "ok": true, "result": {"aborted": true}}));
            continue;
        }
        let _ = send.send((req, generation));
    }
    drop(send);
    let _ = worker.join();
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn combo(s: &str) -> (VIRTUAL_KEY, Vec<VIRTUAL_KEY>) {
        match parse_combo(s) {
            Ok(v) => v,
            Err(_) => panic!("{s}"),
        }
    }

    #[test]
    fn keys_map_the_way_the_ai_writes_them() {
        assert_eq!(combo("enter"), (VK_RETURN, vec![]));
        assert_eq!(combo("cmd+shift+left"), (VK_LEFT, vec![VK_CONTROL, VK_SHIFT]));
        assert_eq!(combo("ctrl + s").1, vec![VK_CONTROL]);
        assert_eq!(combo("win+r").1, vec![VK_LWIN]);
        assert!(parse_combo("hyper+s").is_err());
        assert!(parse_combo("ctrl+nosuchkey").is_err());
    }

    #[test]
    fn a_big_shot_is_averaged_down() {
        let c = Picture { bytes: [10u8, 20, 30, 255].repeat(16), width: 4, height: 4 };
        assert_eq!(downscale(&c, 2, 2), [30u8, 20, 10].repeat(4));
    }

    #[test]
    fn long_pairs_hold_negative_screen_points() {
        assert_eq!(long_pair(1, 2), 0x0002_0001);
        assert_eq!(long_pair(-1, 2) & 0xFFFF, 0xFFFF);
    }
}
