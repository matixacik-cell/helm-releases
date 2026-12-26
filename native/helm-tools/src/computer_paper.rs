//! Drawing: where the paper is, how a stroke is timed, and whether it left a line (the Mac's paper.swift and the pure
//! parts of drag.swift). Pictures are four bytes a pixel and stay in this process. No Win32 here.

use crate::computer_tree::Rect;

pub type Point = (f64, f64);

#[derive(Clone)]
pub struct Picture {
    pub bytes: Vec<u8>,
    pub width: usize,
    pub height: usize,
}

impl Picture {
    /// The part of it inside `r` (its own pixels).
    pub fn crop(&self, r: Rect) -> Option<Picture> {
        let edge = |v: f64, most: usize| (v.round().max(0.0) as usize).min(most);
        let (x0, y0, x1, y1) = (edge(r.x, self.width), edge(r.y, self.height), edge(r.x + r.w, self.width), edge(r.y + r.h, self.height));
        if x1 <= x0 || y1 <= y0 {
            return None;
        }
        let bytes = (y0..y1).flat_map(|y| &self.bytes[(y * self.width + x0) * 4..(y * self.width + x1) * 4]).copied().collect();
        Some(Picture { bytes, width: x1 - x0, height: y1 - y0 })
    }

    fn light(&self, x: usize, y: usize) -> i32 {
        let i = (y * self.width + x) * 4;
        self.bytes[i..i + 3].iter().map(|b| i32::from(*b)).sum()
    }
}

fn differs(a: &[u8], b: &[u8]) -> bool {
    a.iter().zip(b).any(|(x, y)| x.abs_diff(*y) > 12)
}

/// None when the two do not show the same area.
pub fn pixels_changed(a: &Picture, b: &Picture) -> Option<bool> {
    (a.width == b.width && a.height == b.height).then(|| differs(&a.bytes, &b.bytes))
}

/// Finds the paper of a paint page in a picture. A page can name the colour field and say nothing of its canvas, so the
/// names alone can send a drawing into the tools.
pub struct Paper {
    cols: usize,
    rows: usize,
    /// Per cell: one plain colour as a number, or -1 for text, lines, gradients and pictures.
    colour: Vec<i32>,
}

struct Patch {
    key: i32,
    count: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

impl Patch {
    fn area(&self) -> usize {
        (self.right - self.left + 1) * (self.bottom - self.top + 1)
    }

    fn holds(&self, p: &Patch) -> bool {
        self.left <= p.left && self.top <= p.top && self.right >= p.right && self.bottom >= p.bottom && self.area() > p.area()
    }
}

const CELL: usize = 8;

impl Paper {
    pub fn new(p: &Picture) -> Self {
        let (cols, rows) = (p.width / CELL, p.height / CELL);
        let mut colour = vec![-1; cols * rows];
        for row in 0..rows {
            for col in 0..cols {
                let (mut lo, mut hi) = ([255u8; 3], [0u8; 3]);
                for y in row * CELL..(row + 1) * CELL {
                    let from = (y * p.width + col * CELL) * 4;
                    for px in p.bytes[from..from + CELL * 4].chunks_exact(4) {
                        for c in 0..3 {
                            lo[c] = lo[c].min(px[c]);
                            hi[c] = hi[c].max(px[c]);
                        }
                    }
                }
                if (0..3).all(|c| hi[c] - lo[c] <= 4) {
                    let step = |c: usize| ((i32::from(lo[c]) + i32::from(hi[c])) / 2 + 2) / 4;
                    colour[row * cols + col] = step(0) << 16 | step(1) << 8 | step(2);
                }
            }
        }
        Paper { cols, rows, colour }
    }

    fn patches(&self) -> Vec<Patch> {
        let (mut seen, mut found) = (vec![false; self.colour.len()], Vec::new());
        for start in 0..self.colour.len() {
            if self.colour[start] < 0 || seen[start] {
                continue;
            }
            let (x, y) = (start % self.cols, start / self.cols);
            let mut p = Patch { key: self.colour[start], count: 0, left: x, top: y, right: x, bottom: y };
            let mut queue = vec![start];
            seen[start] = true;
            while let Some(i) = queue.pop() {
                let (x, y) = (i % self.cols, i / self.cols);
                p.count += 1;
                p.left = p.left.min(x);
                p.right = p.right.max(x);
                p.top = p.top.min(y);
                p.bottom = p.bottom.max(y);
                let next = [(x > 0).then(|| i - 1), (x + 1 < self.cols).then_some(i + 1), (y > 0).then(|| i - self.cols), (y + 1 < self.rows).then_some(i + self.cols)];
                for n in next.into_iter().flatten() {
                    if !seen[n] && self.colour[n] == p.key {
                        seen[n] = true;
                        queue.push(n);
                    }
                }
            }
            found.push(p);
        }
        found
    }

    /// The page behind everything reaches both sides of the window. A sheet of paper does not.
    fn behind(&self, p: &Patch) -> bool {
        p.left <= 1 && p.right + 2 >= self.cols || p.top <= 1 && p.bottom + 2 >= self.rows
    }

    /// The sheet to draw on, in pixels of the picture. `least`: the smallest sheet worth drawing on.
    pub fn find(&self, least: (f64, f64)) -> Option<Rect> {
        let all = self.patches();
        let white = |k: i32| (k >> 16).min(k >> 8 & 255).min(k & 255) >= 60;
        let score = |p: &Patch| p.count as f64 * if white(p.key) { 3.0 } else { 1.0 } * if self.behind(p) { 0.3 } else { 1.0 };
        let mut best = all.iter().filter(|p| ((p.right - p.left + 1) * CELL) as f64 >= least.0 && ((p.bottom - p.top + 1) * CELL) as f64 >= least.1).max_by(|a, b| score(a).total_cmp(&score(b)))?;
        // A closed outline cuts the sheet in two: go back out to the whole sheet.
        while let Some(outer) = all.iter().filter(|p| p.key == best.key && p.holds(best) && !self.behind(p)).min_by_key(|p| p.area()) {
            best = outer;
        }
        let same = (best.top..=best.bottom).flat_map(|y| (best.left..=best.right).map(move |x| (x, y))).filter(|(x, y)| self.colour[y * self.cols + x] == best.key).count();
        if (same as f64) < 0.4 * best.area() as f64 {
            return None;
        }
        let px = |n: usize| (n * CELL) as f64;
        Some(Rect { x: px(best.left), y: px(best.top), w: px(best.right - best.left + 1), h: px(best.bottom - best.top + 1) })
    }

    /// How much of a box is one single colour. A sheet with a drawing on it stays high, a colour field is near zero.
    pub fn plain(&self, b: Rect) -> f64 {
        let cell = |v: f64, most: usize| ((v.max(0.0) as usize) / CELL).min(most);
        let (x0, x1, y0, y1) = (cell(b.x, self.cols), cell(b.x + b.w, self.cols), cell(b.y, self.rows), cell(b.y + b.h, self.rows));
        if x1 <= x0 || y1 <= y0 {
            return 0.0;
        }
        let mut counts = std::collections::HashMap::new();
        for y in y0..y1 {
            for c in &self.colour[y * self.cols + x0..y * self.cols + x1] {
                if *c >= 0 {
                    *counts.entry(*c).or_insert(0usize) += 1;
                }
            }
        }
        counts.values().max().copied().unwrap_or(0) as f64 / ((x1 - x0) * (y1 - y0)) as f64
    }
}

/// Is this box the sheet to draw on? If it is a colour field or a tool and a plain sheet lies elsewhere in the same
/// window, that sheet. `asked` and the answer are in the window's own points; `scale`: pixels per point.
pub fn sheet_for(p: &Picture, asked: Rect, scale: f64) -> Rect {
    let seen = Paper::new(p);
    if seen.plain(Rect { x: asked.x * scale, y: asked.y * scale, w: asked.w * scale, h: asked.h * scale }) >= 0.3 {
        return asked;
    }
    let Some(s) = seen.find((160.0 * scale, 120.0 * scale)) else { return asked };
    let there = Rect { x: s.x / scale, y: s.y / scale, w: s.w / scale, h: s.h / scale };
    let shared = there.intersection(&asked).map_or(0.0, |r| r.w * r.h);
    if there.w * there.h >= 0.8 * asked.w * asked.h && shared < 0.5 * asked.w * asked.h {
        there
    } else {
        asked
    }
}

/// How much of a stroke left something new, from 0 to 1. A colour picker that moved its marker, or a page that redrew
/// something elsewhere, is not a line.
pub fn inked(before: &Picture, after: &Picture, path: &[Point], reach: f64) -> f64 {
    if before.width != after.width || before.height != after.height {
        return 0.0;
    }
    let r = (reach.round() as i64).max(1);
    let (mut all, mut hits) = (0usize, 0usize);
    let span = |c: i64, most: usize| (c - r).max(0) as usize..((c + r + 1).max(0) as usize).min(most);
    for pair in path.windows(2) {
        let ((ax, ay), (bx, by)) = (pair[0], pair[1]);
        let n = (((bx - ax).hypot(by - ay) / reach.max(2.0)) as usize).max(1);
        for k in 0..=n {
            let t = k as f64 / n as f64;
            let (cx, cy) = ((ax + t * (bx - ax)) as i64, (ay + t * (by - ay)) as i64);
            all += 1;
            let hit = span(cy, before.height).any(|y| {
                span(cx, before.width).any(|x| {
                    let i = (y * before.width + x) * 4;
                    differs(&before.bytes[i..i + 3], &after.bytes[i..i + 3])
                })
            });
            hits += usize::from(hit);
        }
    }
    if all == 0 { 0.0 } else { hits as f64 / all as f64 }
}

/// Is there something drawn right at the spot, in an app that says nothing about its text? The text cursor is one thin
/// line; letters change in many columns.
pub fn text_drawn(p: &Picture, at: Point, scale: f64) -> bool {
    let span = |from: f64, to: f64, most: usize| (from.floor().max(0.0) as usize).min(most)..(to.ceil().max(0.0) as usize).min(most);
    let (xs, ys) = (span(at.0 - 60.0 * scale, at.0 + 60.0 * scale, p.width), span(at.1 - 7.0 * scale, at.1 + 7.0 * scale, p.height));
    if xs.is_empty() || ys.is_empty() {
        return true;
    }
    let ground = p.light((at.0.max(0.0) as usize).min(p.width - 1), ys.start);
    let columns = xs.filter(|x| ys.clone().any(|y| (p.light(*x, y) - ground).abs() > 90)).count();
    columns as f64 > 4.0 * scale
}

/// The area the strokes can change, with a little around it.
pub fn stroke_area(points: impl Iterator<Item = Point>, within: Rect) -> Option<Rect> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for (x, y) in points {
        (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
    }
    (x0 <= x1).then(|| Rect { x: x0 - 24.0, y: y0 - 24.0, w: x1 - x0 + 48.0, h: y1 - y0 + 48.0 })?.intersection(&within)
}

fn length(path: &[Point]) -> f64 {
    path.windows(2).map(|p| (p[1].0 - p[0].0).hypot(p[1].1 - p[0].1)).sum()
}

/// A stroke's own time: a page reads the pointer once per frame, so a long line needs time for its length.
fn natural(path: &[Point]) -> f64 {
    (length(path) * 0.4).clamp(60.0, 1200.0)
}

/// How much a whole drawing is squeezed, so that it stays under about eight seconds.
pub fn pen_of(paths: &[Vec<Point>]) -> f64 {
    (8000.0 / paths.iter().map(|p| natural(p)).sum::<f64>().max(1.0)).min(1.0)
}

fn sharp(a: Point, b: Point, c: Point) -> bool {
    let (ux, uy, vx, vy) = (b.0 - a.0, b.1 - a.1, c.0 - b.0, c.1 - b.1);
    let d = ux.hypot(uy) * vx.hypot(vy);
    d > 0.0 && (ux * vx + uy * vy) / d < 0.75
}

const FRAME_MS: f64 = 18.0;

pub struct Stroke {
    /// How long the button rests before the first move.
    pub hold: f64,
    /// When the pointer is where, counted from the end of `hold`.
    pub moves: Vec<(f64, Point)>,
    /// When the button goes up.
    pub end: f64,
}

/// One stroke in small steps against absolute times (a pause per step would add up). `pen`: it draws a line, and is
/// squeezed by that much.
pub fn stroke(path: &[Point], pen: Option<f64>, duration: Option<f64>, hold: f64) -> Stroke {
    let own = natural(path);
    let ms = match pen {
        Some(p) => (own * p).max(60.0).max(duration.unwrap_or(0.0).min(1200.0)),
        None => duration.unwrap_or(own).clamp(60.0, 1200.0),
    };
    let (whole, edges) = (length(path), path.len().saturating_sub(1));
    let (mut moves, mut at) = (Vec::new(), 0.0);
    for j in 0..edges {
        let (a, b) = (path[j], path[j + 1]);
        let long = (b.0 - a.0).hypot(b.1 - a.1);
        let span = if whole == 0.0 { ms / edges as f64 } else { ms * long / whole };
        let count = (long / 6.0).max(span * 0.12).ceil().max(1.0) as usize;
        for k in 1..=count {
            let t = k as f64 / count as f64;
            moves.push((at + t * span, (a.0 + t * (b.0 - a.0), a.1 + t * (b.1 - a.1))));
        }
        at += span;
        // Rest one frame on a sharp corner and at the end, so the page sees that very point.
        if pen.is_some() && (j + 1 == edges || sharp(a, b, path[j + 2])) {
            at += FRAME_MS;
        }
    }
    Stroke { hold: if pen.is_some() { hold.max(FRAME_MS) } else { hold }, moves, end: at }
}

/// A screen point as SendInput wants it: 0 to 65535 over all displays together.
pub fn over_all_displays(p: (i32, i32), all: (i32, i32, i32, i32)) -> (i32, i32) {
    let part = |v: i32, from: i32, size: i32| ((i64::from(v - from) * 65536 + i64::from(size) - 1) / i64::from(size.max(1))).clamp(0, 65535) as i32;
    (part(p.0, all.0, all.2), part(p.1, all.1, all.3))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(w: usize, h: usize, v: u8) -> Picture {
        Picture { bytes: [v, v, v, 255].repeat(w * h), width: w, height: h }
    }

    fn fill(p: &mut Picture, r: (usize, usize, usize, usize), f: impl Fn(usize, usize) -> [u8; 3]) {
        for y in 0..r.3 {
            for x in 0..r.2 {
                let i = ((r.1 + y) * p.width + r.0 + x) * 4;
                p.bytes[i..i + 3].copy_from_slice(&f(x, y));
            }
        }
    }

    fn line(p: &mut Picture, path: &[Point]) {
        for w in path.windows(2) {
            let n = (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1) as usize;
            for k in 0..=n {
                let t = k as f64 / n as f64;
                let (x, y) = (w[0].0 + t * (w[1].0 - w[0].0), w[0].1 + t * (w[1].1 - w[0].1));
                fill(p, (x as usize - 1, y as usize - 1, 3, 3), |_, _| [20; 3]);
            }
        }
    }

    const FIELD: Rect = Rect { x: 10.0, y: 72.0, w: 230.0, h: 230.0 };
    const SHEET: Rect = Rect { x: 272.0, y: 24.0, w: 600.0, h: 496.0 };
    const FRAME: [Point; 5] = [(360.0, 60.0), (780.0, 60.0), (780.0, 480.0), (360.0, 480.0), (360.0, 60.0)];

    /// A paint page: a colour field on the left, a white sheet on the right.
    fn paint(desk: u8) -> Picture {
        let mut p = page(904, 560, desk);
        fill(&mut p, (10, 72, 230, 230), |x, y| {
            let (v, s) = (1.0 - y as f64 / 230.0, x as f64 / 230.0);
            [(v * 255.0 * (1.0 - s)) as u8, (v * 255.0 * (1.0 - s)) as u8, (v * (255.0 - s * 17.0)) as u8]
        });
        fill(&mut p, (272, 24, 600, 496), |_, _| [255; 3]);
        p
    }

    #[test]
    fn finds_the_sheet_and_not_the_colour_field() {
        for desk in [216, 40] {
            assert_eq!(Paper::new(&paint(desk)).find((160.0, 120.0)), Some(SHEET), "{desk}");
            assert_eq!(sheet_for(&paint(desk), FIELD, 1.0), SHEET);
            assert_eq!(sheet_for(&paint(desk), SHEET, 1.0), SHEET);
        }
        // Also with a frame drawn on it already, and on a page of text there is none.
        let mut drawn = paint(216);
        line(&mut drawn, &FRAME);
        assert_eq!(Paper::new(&drawn).find((160.0, 120.0)), Some(SHEET));
        assert!(Paper::new(&drawn).plain(SHEET) > 0.6 && Paper::new(&drawn).plain(FIELD) < 0.1);
    }

    #[test]
    fn a_line_is_a_line_and_a_moved_marker_is_not() {
        let clean = paint(216);
        let (mut drawn, mut marker, mut stuck) = (clean.clone(), clean.clone(), clean.clone());
        line(&mut drawn, &FRAME);
        fill(&mut marker, (772, 472, 16, 16), |_, _| [0; 3]);
        line(&mut stuck, &[FRAME[0], (400.0, 60.0)]);
        assert!(inked(&clean, &drawn, &FRAME, 4.0) > 0.95);
        assert!(inked(&clean, &marker, &FRAME, 4.0) < 0.1 && inked(&clean, &stuck, &FRAME, 4.0) < 0.2);
        assert_eq!(inked(&clean, &clean, &FRAME, 4.0), 0.0);
        assert_eq!((pixels_changed(&clean, &marker), pixels_changed(&clean, &clean), pixels_changed(&clean, &page(9, 9, 0))), (Some(true), Some(false), None));
    }

    #[test]
    fn letters_at_the_spot_are_text_and_the_caret_is_not() {
        let mut p = page(300, 60, 255);
        assert!(!text_drawn(&p, (150.0, 30.0), 1.0));
        fill(&mut p, (150, 24, 2, 12), |_, _| [0; 3]);
        assert!(!text_drawn(&p, (140.0, 30.0), 1.0));
        for x in (100..190).step_by(5) {
            fill(&mut p, (x, 24, 1, 12), |_, _| [0; 3]);
        }
        assert!(text_drawn(&p, (140.0, 30.0), 1.0) && text_drawn(&p, (900.0, 900.0), 1.0));
    }

    #[test]
    fn a_stroke_passes_every_corner_in_time() {
        let path = [(10.0, 10.0), (110.0, 10.0), (110.0, 60.0)];
        let s = stroke(&path, Some(1.0), None, 0.0);
        assert!(path[1..].iter().all(|c| s.moves.iter().any(|(_, p)| p == c)), "a corner is missing");
        assert!(s.moves.windows(2).all(|m| m[0].0 <= m[1].0 && (m[1].1 .0 - m[0].1 .0).hypot(m[1].1 .1 - m[0].1 .1) <= 6.01));
        assert_eq!((s.hold, s.end.round()), (18.0, 96.0));
        assert_eq!(stroke(&path, None, Some(300.0), 40.0).end.round(), 300.0);
        assert_eq!(stroke(&[(5.0, 5.0), (5.0, 5.0)], None, None, 0.0).moves.last().unwrap().1, (5.0, 5.0));
        // A big drawing is squeezed as a whole.
        let many = vec![vec![(0.0, 0.0), (900.0, 0.0)]; 100];
        assert!(pen_of(&many) < 0.3 && pen_of(&many[..1]) == 1.0);
    }

    #[test]
    fn areas_and_displays() {
        let win = Rect { x: 0.0, y: 0.0, w: 200.0, h: 100.0 };
        assert_eq!(stroke_area([(50.0, 50.0), (100.0, 60.0)].into_iter(), win), Some(Rect { x: 26.0, y: 26.0, w: 98.0, h: 58.0 }));
        assert_eq!(stroke_area([(500.0, 500.0)].into_iter(), win), None);
        assert_eq!(stroke_area(std::iter::empty(), win), None);
        let cut = page(10, 10, 7).crop(Rect { x: 8.0, y: -2.0, w: 10.0, h: 5.0 }).unwrap();
        assert_eq!((cut.width, cut.height, cut.bytes.len()), (2, 3, 24));
        // A second display to the left of the main one starts below zero. Windows turns the number back into the pixel.
        let all = (-1920, 0, 3840, 1080);
        for p in [(-1920, 0), (-1, 540), (0, 7), (1919, 1079), (333, 333)] {
            let (x, y) = over_all_displays(p, all);
            assert_eq!(((i64::from(x) * 3840 / 65536) as i32 - 1920, (i64::from(y) * 1080 / 65536) as i32), p);
        }
    }
}
