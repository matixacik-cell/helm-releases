//! `helm-tools computer-watch <window> <process> <Helm's process>`: where one window is and whether something lies over
//! it, one JSON line whenever that changes (the Mac's overlay/watch.ts), for notes that Helm draws on it. A program of its
//! own, because the helper does one thing at a time. No titles, no pixels. It ends with the window or with Helm.

use super::*;
use windows::Win32::Foundation::WAIT_TIMEOUT;
use windows::Win32::System::Threading::{WaitForSingleObject, PROCESS_SYNCHRONIZE};

/// Does an ordinary window lie over it? The taskbar, menus and Helm's own see-through windows do not count, like the
/// other layers on the Mac.
fn covered(hwnd: HWND) -> bool {
    let frame = rect_of(hwnd);
    let mut above = hwnd;
    // The order may change while it is read: never forever.
    for _ in 0..2000 {
        let Ok(next) = (unsafe { GetWindow(above, GW_HWNDPREV) }) else { return false };
        above = next;
        let style = unsafe { GetWindowLongW(above, GWL_EXSTYLE) } as u32;
        if style & (WS_EX_TOPMOST.0 | WS_EX_TRANSPARENT.0 | WS_EX_TOOLWINDOW.0) == 0 && on_screen(above) && rect_of(above).intersection(&frame).is_some_and(|r| r.w > 1.0 && r.h > 1.0) {
            return true;
        }
    }
    false
}

fn now(hwnd: HWND, pid: u32) -> Value {
    if !unsafe { IsWindow(Some(hwnd)) }.as_bool() || class_of(hwnd) != STORE_FRAME && process_of(hwnd) != pid {
        return json!("gone");
    }
    if !on_screen(hwnd) || covered(hwnd) {
        return json!("hidden");
    }
    let r = rect_of(hwnd);
    json!({"frame": {"x": r.x, "y": r.y, "w": r.w, "h": r.h}})
}

pub fn main(args: &[String]) -> i32 {
    let numbers: Vec<i64> = args.iter().filter_map(|a| a.parse().ok()).collect();
    let [window, pid, helm] = numbers[..] else {
        eprintln!("usage: helm-tools computer-watch <window> <process> <Helm's process>");
        return 2;
    };
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let Ok(helm) = (unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, helm as u32) }) else { return 1 };
    let hwnd = HWND(window as isize as *mut core::ffi::c_void);
    let mut told = Value::Null;
    loop {
        let state = now(hwnd, pid as u32);
        if state != told {
            let mut out = std::io::stdout().lock();
            if writeln!(out, "{state}").and_then(|()| out.flush()).is_err() {
                return 0;
            }
            told = state;
        }
        if told == "gone" || unsafe { WaitForSingleObject(helm, if told == "hidden" { 180 } else { 50 }) } != WAIT_TIMEOUT {
            return 0;
        }
    }
}
