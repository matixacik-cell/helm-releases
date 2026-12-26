//! Clicks by x,y in a window without readable text, judged by its pixels (the decisions are in computer_pixels.rs).

use super::*;
use crate::computer_pixels::{judge, moved, Differences};

/// The windows of an app, its menus and dialogs too: those are windows of their own and not in the picture of this one.
fn shown_windows(pid: u32) -> HashSet<isize> {
    unsafe extern "system" fn add(hwnd: HWND, list: LPARAM) -> BOOL {
        let out = unsafe { &mut *(list.0 as *mut (u32, HashSet<isize>)) };
        // A hint that shows by itself is no answer to a click.
        let hint = |h: HWND| unsafe { GetWindowLongW(h, GWL_EXSTYLE) } as u32 & WS_EX_TRANSPARENT.0 != 0 || class_of(h) == "tooltips_class32";
        if process_of(hwnd) == out.0 && on_screen(hwnd) && !hint(hwnd) {
            out.1.insert(hwnd.0 as isize);
        }
        true.into()
    }
    let mut out = (pid, HashSet::new());
    unsafe {
        let _ = EnumWindows(Some(add), LPARAM(&mut out as *mut (u32, HashSet<isize>) as isize));
    }
    out.1
}

/// The app's window at a spot, where it is, and the spot in pixels of its picture.
fn under(p: (f64, f64)) -> Option<(HWND, RECT, (f64, f64))> {
    let at = to_screen(p.0, p.1);
    let hwnd = unsafe { GetAncestor(WindowFromPoint(at), GA_ROOT) };
    let r = frame_of_window(hwnd);
    (!hwnd.is_invalid() && r.right > r.left && r.bottom > r.top).then(|| (hwnd, r, (f64::from(at.x - r.left), f64::from(at.y - r.top))))
}

impl Ui {
    /// Before a click by x,y: is the spot still what the model saw? Asked before the app comes forward, which repaints
    /// it. A picture that is gone, or a window that cannot be seen, stops nothing.
    pub fn check_spot(&self, p: (f64, f64), seen: Option<i64>, job: &Job) -> R<()> {
        let Some(seen) = self.picture(seen) else { return Ok(()) };
        let Some((hwnd, area, at)) = under(p).filter(|u| u.0 == seen.window) else { return Ok(()) };
        let Ok(now) = capture(Some(hwnd), area) else { return Ok(()) };
        let changed = moved(&seen.picture, &now, || {
            job.sleep(60.0)?;
            capture(Some(hwnd), area)
        }, at, scale());
        match changed {
            Ok(true) => say("PICTURE_CHANGED"),
            Err(Fail::Aborted) => Err(Fail::Aborted),
            _ => Ok(()),
        }
    }

    /// A click whose effect is read from the pixels. What the mere pointer changes (a hover) is in the picture before.
    pub fn watched_click(&self, p: (f64, f64), pid: u32, real: bool, job: &Job, click: impl FnOnce() -> R<()>) -> R<()> {
        let start = Instant::now();
        let mut before = None;
        if let Some((hwnd, area, at)) = under(p) {
            if !real {
                if let Some((inner, local)) = window_at(to_screen(p.0, p.1)) {
                    let _ = unsafe { PostMessageW(Some(inner), WM_MOUSEMOVE, WPARAM(0), LPARAM(long_pair(local.x, local.y))) };
                }
                job.sleep(30.0)?;
            }
            if let Ok(first) = capture(Some(hwnd), area) {
                job.sleep(35.0)?;
                if let Ok(second) = capture(Some(hwnd), area) {
                    let busy = Differences::new(&first, &second, scale(), &HashSet::new()).cells;
                    before = Some((second, busy, hwnd, area, at, shown_windows(pid)));
                }
            }
        }
        let ready = start.elapsed();
        click()?;
        let Some((old, busy, hwnd, area, at, windows)) = before else { return Ok(()) };
        let clicked = Instant::now();
        let mut result = ("unsure", false);
        loop {
            job.sleep(20.0)?;
            // A menu or a dialog opened, or this window closed.
            if shown_windows(pid) != windows {
                result = ("changed", false);
                break;
            }
            let Ok(now) = capture(Some(hwnd), area) else { break };
            result = judge(&old, &now, &busy, at, scale());
            if result.0 == "changed" || clicked.elapsed() >= Duration::from_millis(150) {
                break;
            }
        }
        if let Some(record) = self.clicks.borrow_mut().last_mut() {
            record["pixels"] = json!({"answer": result.0, "caret": result.1, "before_ms": ready.as_millis() as u64, "after_ms": clicked.elapsed().as_millis() as u64});
        }
        Ok(())
    }
}
