//! Did a click do anything, in a window that has no text to read (the Mac's pixels.swift)? The window is compared with
//! itself, before and after, in memory. Only a word comes out. A change is a change on the screen and nothing more: it
//! never says that something was sent, paid or deleted. No Win32 here.

use crate::computer_paper::{Picture, Point};
use crate::computer_tree::Rect;
use std::collections::{HashMap, HashSet};

const CELL: usize = 8;

/// What differs between two pictures of one window, as separate patches.
pub struct Differences {
    pub patches: Vec<Rect>,
    /// A thin upright line came or went: the text cursor, which blinks by itself.
    pub caret: Option<Rect>,
    pub cells: HashSet<usize>,
}

impl Differences {
    /// `scale`: pixels per point. `busy`: cells that were moving before the click already (a video, a spinner).
    pub fn new(a: &Picture, b: &Picture, scale: f64, busy: &HashSet<usize>) -> Self {
        if a.width != b.width || a.height != b.height {
            return Differences { patches: vec![Rect { x: 0.0, y: 0.0, w: b.width as f64, h: b.height as f64 }], caret: None, cells: HashSet::new() };
        }
        let (w, cols) = (a.width, a.width.div_ceil(CELL));
        let mut boxes: HashMap<usize, (usize, usize, usize, usize)> = HashMap::new();
        for (y, (p, q)) in a.bytes.chunks_exact(w * 4).zip(b.bytes.chunks_exact(w * 4)).enumerate() {
            // Most rows are equal, and comparing them whole is quick.
            if p == q {
                continue;
            }
            for (x, (m, n)) in p.chunks_exact(4).zip(q.chunks_exact(4)).enumerate() {
                if m[..3].iter().zip(&n[..3]).all(|(m, n)| m.abs_diff(*n) <= 12) {
                    continue;
                }
                let o = boxes.entry(y / CELL * cols + x / CELL).or_insert((x, y, x, y));
                *o = (o.0.min(x), o.1.min(y), o.2.max(x), o.3.max(y));
            }
        }
        let cells: HashSet<usize> = boxes.keys().copied().collect();
        let mut left: HashSet<usize> = cells.difference(busy).copied().collect();
        let (mut patches, mut caret) = (Vec::new(), None);
        while let Some(first) = left.iter().next().copied() {
            left.remove(&first);
            let (mut todo, mut r) = (vec![first], boxes[&first]);
            while let Some(c) = todo.pop() {
                let o = boxes[&c];
                r = (r.0.min(o.0), r.1.min(o.1), r.2.max(o.2), r.3.max(o.3));
                for (dy, dx) in (-1i64..=1).flat_map(|dy| (-1i64..=1).map(move |dx| (dy, dx))) {
                    let (x, y) = ((c % cols) as i64 + dx, (c / cols) as i64 + dy);
                    if x >= 0 && y >= 0 && x < cols as i64 {
                        let n = y as usize * cols + x as usize;
                        if left.remove(&n) {
                            todo.push(n);
                        }
                    }
                }
            }
            let patch = Rect { x: r.0 as f64, y: r.1 as f64, w: (r.2 - r.0 + 1) as f64, h: (r.3 - r.1 + 1) as f64 };
            if patch.w <= (3.0 * scale).max(2.0) && patch.h >= 8.0 * scale && patch.h <= 48.0 * scale {
                caret = Some(patch);
            } else {
                patches.push(patch);
            }
        }
        Differences { patches, caret, cells }
    }

    fn at(&self, spot: &Rect) -> bool {
        self.patches.iter().any(|p| p.intersects(spot))
    }
}

/// The small area around a spot that belongs to it: about the size of a button.
fn around(p: Point, scale: f64) -> Rect {
    Rect { x: p.0 - 44.0 * scale, y: p.1 - 22.0 * scale, w: 88.0 * scale, h: 44.0 * scale }
}

/// Is the spot no longer what it was in the picture somebody aimed at? `again`: the window a moment later, so that what
/// moves by itself there does not count.
pub fn moved<E>(seen: &Picture, now: &Picture, again: impl FnOnce() -> Result<Picture, E>, at: Point, scale: f64) -> Result<bool, E> {
    let (spot, none) = (around(at, scale), HashSet::new());
    if !Differences::new(seen, now, scale, &none).at(&spot) {
        return Ok(false);
    }
    let later = again()?;
    Ok(Differences::new(seen, &later, scale, &Differences::new(now, &later, scale, &none).cells).at(&spot))
}

/// changed: at the spot. elsewhere: only away from it. nothing. unsure: the spot itself was moving before the click.
/// And: did a text cursor show there?
pub fn judge(before: &Picture, after: &Picture, busy: &HashSet<usize>, at: Point, scale: f64) -> (&'static str, bool) {
    let (spot, d) = (around(at, scale), Differences::new(before, after, scale, busy));
    let caret = d.caret.is_some_and(|c| c.intersects(&spot));
    if d.at(&spot) {
        return ("changed", caret);
    }
    let here = at.1.max(0.0) as usize / CELL * before.width.div_ceil(CELL) + at.0.max(0.0) as usize / CELL;
    let answer = if busy.contains(&here) { "unsure" } else if d.patches.is_empty() { "nothing" } else { "elsewhere" };
    (answer, caret)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The Mac's own made-up windows (pixelsFixture), so both helpers give the same answers.
    const BUTTON: (usize, usize, usize, usize) = (200, 200, 120, 36);
    const CARET: (usize, usize, usize, usize) = (244, 208, 2, 18);
    const AT: Point = (250.0, 218.0);

    fn fill(p: &mut Picture, r: (usize, usize, usize, usize), v: u8) {
        for y in r.1..r.1 + r.3 {
            for x in r.0..r.0 + r.2 {
                let i = (y * p.width + x) * 4;
                p.bytes[i..i + 3].fill(v);
            }
        }
    }

    fn window(draw: impl FnOnce(&mut Picture)) -> Picture {
        let mut p = Picture { bytes: vec![250; 1024 * 700 * 4], width: 1024, height: 700 };
        fill(&mut p, BUTTON, 210);
        for x in (216..300).step_by(6) {
            fill(&mut p, (x, 212, 3, 12), 40);
        }
        draw(&mut p);
        p
    }

    fn video(p: &mut Picture, t: usize) {
        for y in (0..180).step_by(12) {
            fill(p, (600, 80 + y, 320, 12), ((y * 3 + t * 40) % 200 + 20) as u8);
        }
    }

    fn cells(a: &Picture, b: &Picture) -> HashSet<usize> {
        Differences::new(a, b, 1.0, &HashSet::new()).cells
    }

    #[test]
    fn says_what_a_click_did_like_the_mac() {
        let still = window(|_| ());
        let say = |a: &Picture, b: &Picture| judge(a, b, &HashSet::new(), AT, 1.0);
        assert_eq!(say(&still, &window(|_| ())), ("nothing", false));
        assert_eq!(say(&still, &window(|p| fill(p, BUTTON, 150))), ("changed", false));
        assert_eq!(say(&still, &window(|p| fill(p, (236, 214, 9, 9), 0))), ("changed", false));
        assert_eq!(say(&still, &window(|p| fill(p, CARET, 0))), ("nothing", true));
        assert_eq!(say(&window(|p| fill(p, CARET, 0)), &still), ("nothing", true));
        assert_eq!(say(&still, &window(|p| fill(p, (200, 200, 120, 8), 216))), ("nothing", false));
        assert_eq!(say(&still, &window(|p| fill(p, (700, 400, 200, 200), 90))), ("elsewhere", false));
        assert_eq!(say(&still, &Picture { bytes: vec![0; 400 * 300 * 4], width: 400, height: 300 }).0, "changed");
    }

    #[test]
    fn what_moves_by_itself_does_not_count() {
        let busy = cells(&window(|p| video(p, 1)), &window(|p| video(p, 2)));
        assert_eq!(judge(&window(|p| video(p, 2)), &window(|p| video(p, 3)), &busy, AT, 1.0).0, "nothing");
        assert_eq!(judge(&window(|p| video(p, 2)), &window(|p| { video(p, 3); fill(p, BUTTON, 150) }), &busy, AT, 1.0).0, "changed");
        let spinner = cells(&window(|p| fill(p, BUTTON, 100)), &window(|p| fill(p, BUTTON, 160)));
        assert_eq!(judge(&window(|p| fill(p, BUTTON, 160)), &window(|p| fill(p, BUTTON, 90)), &spinner, AT, 1.0).0, "unsure");
    }

    #[test]
    fn a_spot_that_is_not_what_it_was_in_the_picture() {
        let still = window(|_| ());
        let stale = |seen: &Picture, now: Picture, later: Picture| moved(seen, &now, || Ok::<_, ()>(later), AT, 1.0).unwrap();
        let other = || window(|p| fill(p, (240, 212, 12, 12), 210));
        assert!(!stale(&still, window(|_| ()), window(|_| ())));
        assert!(stale(&still, other(), other()));
        assert!(!stale(&still, window(|p| fill(p, CARET, 0)), window(|p| fill(p, CARET, 0))));
        assert!(!stale(&window(|p| video(p, 1)), window(|p| video(p, 2)), window(|p| video(p, 3))));
        assert!(!stale(&window(|p| fill(p, BUTTON, 60)), window(|p| fill(p, BUTTON, 100)), window(|p| fill(p, BUTTON, 160))));
    }
}
