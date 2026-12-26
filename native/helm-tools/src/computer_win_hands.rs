//! The person's own mouse and keys, watched only while Helm has an app (the Mac's input.swift). Windows shows every
//! event to a "low-level hook" first. This one never holds an event back, and keeps no key and no text: only that
//! something was pressed, when, and whether it went to the app Helm is in.

use super::*;
use crate::computer_text::input_kind;
use std::sync::atomic::{AtomicU32, AtomicU64};
use std::sync::OnceLock;
use windows::Win32::Foundation::{HINSTANCE, LRESULT};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;

/// What Helm's own events carry, so they are told apart from everybody else's.
pub const MARK: usize = 0x4845_4C4D;

/// The app Helm is in (0: none), and how the events name it.
static APP: AtomicU32 = AtomicU32::new(0);
static APP_INFO: Mutex<Value> = Mutex::new(Value::Null);
static LAST_KEY: AtomicU64 = AtomicU64::new(0);
/// Mouse buttons that are down and are not Helm's, one bit each.
static HELD: AtomicU32 = AtomicU32::new(0);
/// Goes up with everything the person does, also a pointer that only moves.
static TOUCHES: AtomicU64 = AtomicU64::new(0);

struct Hooks {
    thread: u32,
    join: std::thread::JoinHandle<()>,
    since: Instant,
}
static HOOKS: Mutex<Option<Hooks>> = Mutex::new(None);

struct Seen {
    kind: &'static str,
    at: POINT,
    ms: f64,
}

fn queue() -> &'static mpsc::Sender<Seen> {
    static QUEUE: OnceLock<mpsc::Sender<Seen>> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let (send, seen) = mpsc::channel();
        std::thread::spawn(move || report(seen));
        send
    })
}

/// Windows waits for a hook before it goes on, so which window it was for is asked here, on a thread of its own.
fn report(seen: mpsc::Receiver<Seen>) {
    let mut ours = false;
    let mut told: Option<Instant> = None;
    for s in seen {
        let pid = APP.load(Ordering::SeqCst);
        if pid == 0 {
            continue;
        }
        let yes = match s.kind {
            "key" => foreground_pid() == pid,
            // A drag belongs to the window it began in, wherever the pointer is by now.
            "drag" => ours && told.is_none_or(|t| t.elapsed() > Duration::from_millis(100)),
            "click" => {
                ours = shows(s.at, pid);
                ours
            }
            _ => shows(s.at, pid),
        };
        if yes {
            told = Some(Instant::now());
            let app = APP_INFO.lock().map(|a| a.clone()).unwrap_or_default();
            write_line(&json!({"event": "user_input", "kind": s.kind, "app": app, "input_ms": s.ms}));
        }
    }
}

fn note(message: u32, key: u32, extra: usize, at: POINT) {
    if extra == MARK {
        return;
    }
    let button = match message {
        WM_LBUTTONDOWN | WM_LBUTTONUP => 1,
        WM_RBUTTONDOWN | WM_RBUTTONUP => 2,
        WM_MBUTTONDOWN | WM_MBUTTONUP => 4,
        WM_XBUTTONDOWN | WM_XBUTTONUP => 8,
        _ => 0,
    };
    if matches!(message, WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP) {
        HELD.fetch_and(!button, Ordering::SeqCst);
        return;
    }
    if matches!(message, WM_KEYUP | WM_SYSKEYUP) {
        return;
    }
    HELD.fetch_or(button, Ordering::SeqCst);
    TOUCHES.fetch_add(1, Ordering::SeqCst);
    if let Some(kind) = input_kind(message, key, false, HELD.load(Ordering::SeqCst) != 0) {
        let ms = now_ms();
        if kind == "key" {
            LAST_KEY.store(ms as u64, Ordering::SeqCst);
        }
        let _ = queue().send(Seen { kind, at, ms });
    }
}

unsafe extern "system" fn mouse_hook(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        if code >= 0 {
            let m = &*(l.0 as *const MSLLHOOKSTRUCT);
            note(w.0 as u32, 0, m.dwExtraInfo, m.pt);
        }
        CallNextHookEx(None, code, w, l)
    }
}

unsafe extern "system" fn key_hook(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        if code >= 0 {
            let k = &*(l.0 as *const KBDLLHOOKSTRUCT);
            note(w.0 as u32, k.vkCode, k.dwExtraInfo, POINT::default());
        }
        CallNextHookEx(None, code, w, l)
    }
}

fn stop() {
    let old = HOOKS.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(h) = old {
        let _ = unsafe { PostThreadMessageW(h.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
        let _ = h.join.join();
    }
    HELD.store(0, Ordering::SeqCst);
}

/// Fresh hooks in place of the old ones. False when Windows does not give them.
fn start() -> bool {
    stop();
    queue();
    let (tell, told) = mpsc::channel();
    let join = std::thread::spawn(move || unsafe {
        let module = GetModuleHandleW(PCWSTR::null()).ok().map(|m| HINSTANCE(m.0));
        let mut m = MSG::default();
        // Makes the queue that `stop` posts to.
        let _ = PeekMessageW(&mut m, None, 0, 0, PM_NOREMOVE);
        let hooks = [SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0), SetWindowsHookExW(WH_KEYBOARD_LL, Some(key_hook), module, 0)];
        let ok = hooks.iter().all(Result::is_ok);
        let _ = tell.send(ok.then(|| GetCurrentThreadId()));
        while ok && GetMessageW(&mut m, None, 0, 0).0 > 0 {}
        for h in hooks.into_iter().flatten() {
            let _ = UnhookWindowsHookEx(h);
        }
    });
    let Ok(Some(thread)) = told.recv() else { return false };
    *HOOKS.lock().unwrap_or_else(|e| e.into_inner()) = Some(Hooks { thread, join, since: Instant::now() });
    true
}

fn age() -> Option<Duration> {
    HOOKS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|h| h.since.elapsed())
}

/// `control {on, app}`: from now on Helm hears when the person uses that app.
pub fn control(req: &Value) -> R<Value> {
    let app = if req["on"].as_bool() == Some(true) { Some(find_app(req["app"].as_str())?) } else { None };
    APP.store(0, Ordering::SeqCst);
    let Some(app) = app else {
        stop();
        return Ok(json!({"on": false}));
    };
    if let Ok(mut info) = APP_INFO.lock() {
        *info = app_info(&app);
    }
    if !start() {
        return say(format!("Helm could not check for your input in {}. Read the app again.", app.name));
    }
    APP.store(app.pid, Ordering::SeqCst);
    Ok(json!({"on": true, "app": app_info(&app)}))
}

/// Never into the person's own typing or dragging, wherever that is: waits for a pause, at most two seconds.
pub fn wait(job: &Job) -> R<()> {
    job.check()?;
    if stays_behind() {
        return Ok(());
    }
    // Windows takes a hook away without a word when the computer was too busy to answer it in time.
    if age().is_some_and(|a| a > Duration::from_secs(30)) {
        start();
    }
    let end = Instant::now() + Duration::from_secs(2);
    loop {
        let last = LAST_KEY.load(Ordering::SeqCst);
        let typing = last != 0 && now_ms() - (last as f64) < 120.0;
        let held = [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].into_iter().any(|b| unsafe { GetAsyncKeyState(i32::from(b.0)) } < 0);
        if !typing && !held {
            return Ok(());
        }
        if Instant::now() >= end {
            return say("The user is still typing or dragging. Wait for a pause and read the app again.");
        }
        job.sleep(10.0)?;
    }
}

/// While a drag runs, anything the person does ends it, a pointer that only moves too.
pub struct Watch {
    from: u64,
    own: bool,
}

impl Watch {
    pub fn new() -> R<Watch> {
        let own = age().is_none();
        if !start() {
            return say("Cannot check for your input. No drag was started.");
        }
        Ok(Watch { from: TOUCHES.load(Ordering::SeqCst), own })
    }

    pub fn touched(&self) -> bool {
        TOUCHES.load(Ordering::SeqCst) != self.from
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        if self.own {
            stop();
        }
    }
}
