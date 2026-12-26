//! Drag and draw (the Mac's drag.swift): along a path with the button held, first as messages to the window itself, with
//! the real pointer only when the app does not listen to those. It ends the moment the person touches anything.

use super::*;
use crate::computer_paper::{inked, pen_of, pixels_changed, sheet_for, stroke, stroke_area, Point};

const COVERED: &str = "Another window covers the drag.";

/// The window of that app on top at a point.
fn window_on_top(p: Point, pid: u32) -> Option<HWND> {
    if !shows_at(p.0, p.1, pid) {
        return None;
    }
    let root = unsafe { GetAncestor(WindowFromPoint(to_screen(p.0, p.1)), GA_ROOT) };
    (!root.is_invalid()).then_some(root)
}

fn rect_from(v: &Value) -> Option<Rect> {
    let n: Vec<f64> = v.as_array()?.iter().filter_map(num).collect();
    (n.len() == 4).then(|| Rect { x: n[0], y: n[1], w: n[2], h: n[3] })
}

fn within(all: Rect, r: Rect) -> bool {
    r.x >= all.x && r.y >= all.y && r.x + r.w <= all.x + all.w && r.y + r.h <= all.y + all.h
}

fn paths_of(a: &Value) -> R<Vec<Vec<Point>>> {
    let raw = a["strokes"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    if raw.is_empty() {
        return say("Drag needs at least one stroke.");
    }
    if raw.len() > 400 {
        return say("Use at most 400 strokes.");
    }
    if raw.iter().filter_map(Value::as_array).map(Vec::len).sum::<usize>() > 20_000 {
        return say("Use at most 20,000 points.");
    }
    raw.iter().map(|stroke| {
        let points = stroke.as_array().filter(|s| s.len() >= 2).map_or_else(|| say("Each stroke needs at least two points."), Ok)?;
        points.iter().map(|p| {
            let pair = p.as_array().filter(|p| p.len() == 2).and_then(|p| num(&p[0]).zip(num(&p[1]))).or_else(|| num(&p["x"]).zip(num(&p["y"])));
            pair.map_or_else(|| say("Each point needs x and y."), Ok)
        }).collect()
    }).collect()
}

struct Hand<'a> {
    pid: u32,
    window: HWND,
    right: bool,
    mods: Vec<VIRTUAL_KEY>,
    warp: bool,
    watch: &'a hands::Watch,
    job: &'a Job,
}

impl Hand<'_> {
    fn stopped(&self) -> bool {
        self.watch.touched() || self.job.aborted()
    }

    /// True when it is time, false when somebody stopped it.
    fn until(&self, at: Instant) -> bool {
        while !self.stopped() {
            let left = at.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return true;
            }
            std::thread::sleep(left.min(Duration::from_millis(2)));
        }
        false
    }

    fn uncovered(&self, p: Point) -> bool {
        window_on_top(p, self.pid) == Some(self.window)
    }

    /// One stroke. Ok(false): stopped on the way. The button never stays down.
    fn draw(&self, path: &[Point], pen: Option<f64>, ms: Option<f64>, hold: f64) -> R<bool> {
        let (first, end) = (path[0], path[path.len() - 1]);
        // Both ends, right before it starts: a window may have come in front since the last stroke.
        if !self.uncovered(first) || !self.uncovered(end) {
            return say(COVERED);
        }
        let plan = stroke(path, pen, ms, hold);
        // Messages go to the part of the window the stroke begins in, also when it leaves that part.
        let Some((target, _)) = window_at(to_screen(first.0, first.1)) else { return say(COVERED) };
        let (down, up, held) = if self.right { (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON) } else { (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON) };
        let post = |message: u32, buttons: usize, p: Point| {
            let mut at = to_screen(p.0, p.1);
            unsafe {
                let _ = ScreenToClient(target, &mut at);
                let _ = PostMessageW(Some(target), message, WPARAM(buttons), LPARAM(long_pair(at.x, at.y)));
            }
        };
        let press = |flags| unsafe { SendInput(&[mouse_input(flags, 0)], size_of::<INPUT>() as i32) } == 1;
        let to = |p: Point, buttons: usize| if self.warp { point_to(to_screen(p.0, p.1)) } else { post(WM_MOUSEMOVE, buttons, p) };
        to(first, 0);
        if !self.until(Instant::now() + Duration::from_millis(2)) {
            return Ok(false);
        }
        if !self.warp {
            post(down, held, first);
        } else if !press(if self.right { MOUSEEVENTF_RIGHTDOWN } else { MOUSEEVENTF_LEFTDOWN }) {
            return say("Windows did not take the click (the screen may be locked or asking for permission). Check the app before continuing.");
        }
        let start = Instant::now() + Duration::from_secs_f64(plan.hold / 1000.0);
        let mut last = first;
        let mut whole = self.until(start);
        for (at, p) in &plan.moves {
            whole = whole && self.until(start + Duration::from_secs_f64(at / 1000.0));
            if !whole {
                break;
            }
            last = *p;
            to(last, held);
        }
        whole = whole && self.until(start + Duration::from_secs_f64(plan.end / 1000.0));
        // Something came in front of the end while it ran: let go where it began, never on another app.
        let lost = whole && self.warp && !shows_at(last.0, last.1, self.pid);
        if lost {
            to(first, held);
            last = first;
        }
        if self.warp {
            press(if self.right { MOUSEEVENTF_RIGHTUP } else { MOUSEEVENTF_LEFTUP });
        } else {
            post(up, 0, last);
        }
        if lost { say(COVERED) } else { Ok(whole) }
    }

    /// All of them, with the keys held that the drag asks for. How many were done.
    fn draw_all(&self, paths: &[Vec<Point>], pen: Option<f64>, ms: Option<f64>, hold: f64) -> R<usize> {
        let keys = |up: bool| {
            let flags = if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) };
            let inputs: Vec<INPUT> = self.mods.iter().map(|m| key_input(*m, 0, flags)).collect();
            if inputs.is_empty() { Ok(()) } else { send_keys(&inputs) }
        };
        if !self.mods.is_empty() {
            may_send(Some(self.pid), 0, 0)?;
        }
        keys(false)?;
        let mut done = 0;
        let mut out = Ok(());
        for path in paths {
            if self.stopped() {
                break;
            }
            match self.draw(path, pen, ms, hold) {
                Ok(true) => done += 1,
                Ok(false) => break,
                Err(e) => {
                    out = Err(e);
                    break;
                }
            }
        }
        let _ = keys(true);
        out.map(|()| done)
    }
}

impl Ui {
    pub fn drag(&self, a: &Value, app: &AppRef, job: &Job) -> R<String> {
        let paths = paths_of(a)?;
        let button = a["button"].as_str().unwrap_or("left");
        if !matches!(button, "left" | "right") {
            return say("Use the left or right button.");
        }
        let mods = match &a["modifiers"] {
            Value::Array(m) => m.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("+"),
            m => m.as_str().unwrap_or("").to_string(),
        };
        let mods = if mods.is_empty() { Vec::new() } else { parse_combo(&format!("{mods}+enter"))?.1 };
        let pid = app.pid;
        activate(pid, job)?;
        hands::wait(job)?;
        let outside = || Fail::Say("A point is outside the target window.".into());
        // Another app on top of the start is told apart from a start that is not in the window at all.
        let first = paths[0][0];
        let window = window_on_top(first, pid).ok_or_else(|| if windows_of(pid).iter().any(|w| rect_of(w.hwnd).holds(first)) { Fail::Say(COVERED.into()) } else { outside() })?;
        let frame = rect_of(window);
        if !paths.iter().flatten().all(|p| frame.holds(*p)) {
            return Err(outside());
        }
        let mut area = None;
        if !a["verify"].is_null() {
            let canvas = rect_from(&a["verify"]).filter(|c| !c.empty() && within(frame, *c)).map_or_else(|| say("The canvas is outside the target window."), Ok)?;
            area = Some(stroke_area(paths.iter().flatten().copied(), canvas).map_or_else(|| say("The strokes are outside the canvas."), Ok)?);
        }
        // A plain drag between two spots: only look whether anything changed along the way.
        let look = area.is_none() && a["look"].as_bool() == Some(true);
        if look {
            area = stroke_area(paths.iter().flatten().copied(), frame);
        }
        let draws = area.is_some() && !look;
        let watch = hands::Watch::new()?;
        let pixels = |r: Rect| -> R<Picture> {
            let all = capture(Some(window), frame_of_window(window))?;
            let s = all.width as f64 / frame.w;
            all.crop(Rect { x: (r.x - frame.x) * s, y: (r.y - frame.y) * s, w: r.w * s, h: r.h * s }).map_or_else(|| say("Cannot see the drawing area."), Ok)
        };
        let before = match area {
            Some(r) if look => pixels(r).ok(),
            Some(r) => Some(pixels(r)?),
            None => None,
        };
        // Some pages and apps only listen to the real pointer. It draws only after a try that left nothing.
        // Edge, Chrome and apps built on them see the real pointer in the middle of a drag, without a button, and let go.
        let page = class_of(window).starts_with("Chrome_WidgetWin");
        let pointer = a["retry"].as_bool() == Some(true) || !mods.is_empty() || !draws && (page || self.needs_real(Some(pid), false));
        let warp = pointer && std::env::var("HELM_COMPUTER_NO_WARP").as_deref() != Ok("1");
        let hand = Hand { pid, window, right: button == "right", mods, warp, watch: &watch, job };
        if !paths.iter().all(|p| hand.uncovered(p[0]) && hand.uncovered(p[p.len() - 1])) {
            return say(COVERED);
        }
        job.check()?;
        let start = Instant::now();
        let (ms, hold) = (num(&a["ms"]), num(&a["hold_ms"]).unwrap_or(0.0).clamp(0.0, 1200.0));
        let pen = (draws || a["pen"].as_bool() == Some(true)).then(|| pen_of(&paths));
        let (changed, first_ink) = (Cell::new(None::<bool>), Cell::new(None::<f64>));
        let ink = |strokes: &[Vec<Point>]| -> Option<f64> {
            let (r, before) = (area?, before.as_ref()?);
            let after = pixels(r).ok()?;
            let new = pixels_changed(before, &after)?;
            changed.set(Some(new || changed.get() == Some(true)));
            let s = before.width as f64 / r.w;
            let found = strokes.iter().map(|p| inked(before, &after, &p.iter().map(|(x, y)| ((x - r.x) * s, (y - r.y) * s)).collect::<Vec<_>>(), 4.0 * s));
            Some(found.sum::<f64>() / strokes.len().max(1) as f64)
        };
        let send = || -> R<usize> {
            if !draws {
                return hand.draw_all(&paths, pen, ms, hold);
            }
            // The first stroke is the test. Without a line on the sheet the rest would be wasted.
            let mut count = hand.draw_all(&paths[..1], pen, ms, hold)?;
            if count == 1 {
                for delay in [40, 120] {
                    std::thread::sleep(Duration::from_millis(delay));
                    if let Some(i) = ink(&paths[..1]) {
                        first_ink.set(Some(first_ink.get().unwrap_or(0.0).max(i)));
                    }
                    if first_ink.get().unwrap_or(0.0) >= 0.5 {
                        break;
                    }
                }
                if first_ink.get().unwrap_or(0.0) >= 0.5 {
                    count += hand.draw_all(&paths[1..], pen, ms, hold)?;
                }
            }
            Ok(count)
        };
        // A pointer the person took back is theirs: it is not moved again.
        let count = if warp { with_pointer_at(to_screen(first.0, first.1), send, || !watch.touched())? } else { send()? };
        let took = start.elapsed().as_millis() as u64;
        let delivery = if warp { "warp" } else { "pid" };
        let mut report = json!({"done": count, "delivery": delivery, "ms": took, "interrupted": hand.stopped() || count == 0});
        if draws {
            if count == paths.len() && paths.len() > 1 {
                job.sleep(40.0)?;
                if let Some(i) = ink(&paths) {
                    first_ink.set(Some(i));
                }
            }
            report["changed"] = json!(changed.get());
            report["ink"] = json!(first_ink.get());
        } else if let (true, true, Some(r), Some(before)) = (look, count == paths.len(), area, &before) {
            job.sleep(120.0)?;
            if let Some(new) = pixels(r).ok().and_then(|after| pixels_changed(before, &after)) {
                report["changed"] = json!(new);
            }
        }
        self.drags.borrow_mut().push(report);
        Ok(format!("{count} strokes via {delivery} in {took} ms."))
    }

    /// Is this box really the sheet to draw on? If it is a colour field or a tool and a plain sheet lies elsewhere in the
    /// same window, that sheet.
    pub fn paper(&self, req: &Value) -> R<Value> {
        let Some(asked) = rect_from(&req["frame"]) else { return say("paper needs a frame.") };
        let pid = find_app(req["app"].as_str())?.pid;
        let Some(w) = windows_of(pid).into_iter().find(|w| rect_of(w.hwnd).holds(asked.middle())) else { return say("The canvas is outside the target window.") };
        let frame = rect_of(w.hwnd);
        let seen = capture(Some(w.hwnd), frame_of_window(w.hwnd))?;
        let r = sheet_for(&seen, Rect { x: asked.x - frame.x, y: asked.y - frame.y, ..asked }, seen.width as f64 / frame.w);
        let there = Rect { x: r.x + frame.x, y: r.y + frame.y, ..r };
        Ok(json!({"frame": [there.x, there.y, there.w, there.h], "moved": there != asked}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strokes_are_read_as_pairs_or_points() {
        let told = |v: Value| match paths_of(&v) {
            Ok(p) => format!("{p:?}"),
            Err(e) => e.told()["error"].as_str().unwrap_or("").to_string(),
        };
        assert_eq!(told(json!({"strokes": [[[1, 2], {"x": 3, "y": 4}]]})), "[[(1.0, 2.0), (3.0, 4.0)]]");
        assert_eq!(told(json!({})), "Drag needs at least one stroke.");
        assert_eq!(told(json!({"strokes": [[[1, 2]]]})), "Each stroke needs at least two points.");
        assert_eq!(told(json!({"strokes": [[[1, 2], [3]]]})), "Each point needs x and y.");
    }
}
