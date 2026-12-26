//! Never type over the wrong text: the decisions, from words and numbers alone (the Mac's place.swift and
//! input.swift). Positions are UTF-16 units, as Windows counts them. No Win32 here, so any machine can test it.

use crate::computer_tree::Rect;
use crate::win_rules::plain;
use std::cmp::Ordering;

/// A spot in a text, known by what stands around it.
#[derive(Clone, Debug)]
pub struct TextSpot {
    pub index: usize,
    whole: Vec<u16>,
}

impl TextSpot {
    pub fn new(text: &[u16], at: usize) -> Self {
        TextSpot { index: at.min(text.len()), whole: text.to_vec() }
    }

    /// The same spot in the text as it is now. None when its surroundings are gone or fit in two places.
    pub fn find(&self, text: &[u16]) -> Option<usize> {
        let (index, whole) = (self.index, &self.whole);
        // All that stood before it, or all that stood after it, is as it was: no need to look.
        if text.len() >= index && text[..index] == whole[..index] {
            return Some(index);
        }
        let shifted = (index + text.len()).checked_sub(whole.len());
        if let Some(s) = shifted.filter(|s| text[*s..] == whole[index..]) {
            return Some(s);
        }
        let a = &whole[index.saturating_sub(80)..index];
        let b = &whole[index..(index + 80).min(whole.len())];
        let score = |at: usize| {
            let before = a.iter().rev().zip(text[..at].iter().rev()).take_while(|(x, y)| x == y).count();
            before + b.iter().zip(&text[at..]).take_while(|(x, y)| x == y).count()
        };
        // Typing elsewhere leaves the way to the start or the way to the end as it was.
        let mut spots: Vec<usize> = [Some(index), shifted].into_iter().flatten().filter(|s| *s <= text.len()).collect();
        for (key, end) in [(&a[a.len().saturating_sub(16)..], true), (&b[..b.len().min(16)], false)] {
            if key.len() < 8 || blank(&String::from_utf16_lossy(key)) {
                continue;
            }
            for (from, _) in text.windows(key.len()).enumerate().filter(|(_, w)| *w == key).take(200) {
                spots.push(if end { from + key.len() } else { from });
            }
        }
        spots.sort_unstable();
        spots.dedup();
        let mut ranked: Vec<(usize, usize)> = spots.into_iter().map(|s| (s, score(s))).collect();
        ranked.sort_by_key(|r| std::cmp::Reverse(r.1));
        let best = *ranked.first()?;
        if best.1 < 12.min(a.len() + b.len()) || ranked.get(1).is_some_and(|r| r.1 == best.1) {
            return None;
        }
        Some(best.0)
    }
}

/// The letter an app names for a point, or one that really stands at that height when the named one does not. `place`:
/// where a letter is; they run from the top to the bottom.
pub fn on_row(letters: usize, named: usize, y: f64, place: impl Fn(usize) -> Option<Rect>) -> usize {
    let side = |r: &Rect| if y < r.y { Ordering::Greater } else if y >= r.y + r.h { Ordering::Less } else { Ordering::Equal };
    if place(named).is_none_or(|r| side(&r) == Ordering::Equal) {
        return named;
    }
    let (mut from, mut to) = (0, letters + 1);
    while from < to {
        let at = (from + to) / 2;
        match place(at).map(|r| side(&r)) {
            Some(Ordering::Equal) => return at,
            Some(Ordering::Less) => from = at + 1,
            Some(Ordering::Greater) => to = at,
            None => break,
        }
    }
    named
}

pub fn blank(s: &str) -> bool {
    s.chars().all(|c| c.is_whitespace() || matches!(c, '\u{FFFC}' | '\u{200B}' | '\u{FEFF}'))
}

/// What was sent, as an app may rightly write it: other quotes, or a number, a date or a code in its own form.
pub fn as_sent(sent: &str, reads: &str) -> bool {
    if plain(sent) == plain(reads) {
        return true;
    }
    let core = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    let (a, b) = (core(sent), core(reads));
    let upper = a.to_uppercase();
    !a.is_empty() && (a == b && !sent.chars().any(char::is_alphabetic) || b == upper && a != upper && a.chars().count() > 1)
}

/// Is it only not all there yet? A web page tells what was typed a moment later than it shows it.
pub fn arriving(sent: &str, reads: &str) -> bool {
    let (a, b) = (plain(sent), plain(reads));
    a.len() > b.len() && a.starts_with(&b)
}

/// What stands between the text before and the text after it, which typing left alone.
pub fn written(old: &[u16], replaced: (usize, usize), now: &[u16]) -> Option<(usize, usize)> {
    let tail = old.len().checked_sub(replaced.1)?;
    let end = now.len().checked_sub(tail).filter(|e| *e >= replaced.0)?;
    let (head, foot) = (replaced.0.min(60), tail.min(60));
    let same = now[replaced.0 - head..replaced.0] == old[replaced.0 - head..replaced.0] && now[end..end + foot] == old[replaced.1..replaced.1 + foot];
    same.then_some((replaced.0, end))
}

/// Did the app change some words of what was typed, rather than do something else with it?
pub fn corrected(sent: &str, reads: &str) -> bool {
    let (p, q) = (plain(sent), plain(reads));
    let (a, b): (Vec<&str>, Vec<&str>) = (p.split(' ').filter(|w| !w.is_empty()).collect(), q.split(' ').filter(|w| !w.is_empty()).collect());
    if a.is_empty() || a.len().abs_diff(b.len()) > (a.len() / 3).max(1) {
        return false;
    }
    let (n, m) = (sent.chars().count(), reads.chars().count());
    if a.len() == 1 {
        return !b.is_empty() && b.len() <= 2 && n.abs_diff(m) <= (n / 2).max(3);
    }
    let set = |v: &[&str]| v.iter().map(|w| w.to_lowercase()).collect::<std::collections::HashSet<_>>();
    set(&a).intersection(&set(&b)).count() * 2 >= a.iter().collect::<std::collections::HashSet<_>>().len()
}

/// Keys that take away what is selected.
pub fn erases(combo: &str) -> bool {
    let c = combo.to_lowercase().replace(' ', "").replace("command+", "ctrl+").replace("cmd+", "ctrl+").replace("control+", "ctrl+");
    matches!(c.as_str(), "delete" | "backspace" | "forwarddelete" | "ctrl+x" | "ctrl+v" | "ctrl+shift+v" | "shift+delete" | "shift+insert" | "ctrl+delete" | "ctrl+backspace")
}

pub fn selects_all(combo: &str) -> bool {
    matches!(combo.to_lowercase().replace(' ', "").as_str(), "ctrl+a" | "cmd+a" | "control+a" | "command+a")
}

/// What stands where the keys would go.
pub struct Before<'a> {
    pub selected: &'a str,
    /// The caret's line, or all of a one-line field.
    pub line: &'a str,
    pub one_line: bool,
    /// The keyboard was put there by a click on a spot (x,y), not by a field's name.
    pub by_spot: bool,
    pub chose_all: bool,
    pub typing: bool,
}

/// Why these keys must not go out: the error and the words that are in the way. None = they may.
pub fn in_the_way<'a>(b: &Before<'a>) -> Option<(&'static str, &'a str)> {
    if !blank(b.selected) {
        // A field by name that was selected on purpose, or a one-line field that offers its text to be typed over (the
        // name in a Save window, the address of a browser).
        return (b.by_spot || !b.chose_all && !b.one_line).then_some(("TEXT_SELECTED", b.selected));
    }
    (b.typing && b.by_spot && !blank(b.line)).then_some(("TEXT_ON_LINE", b.line))
}

/// What the person did, from one Windows input message: nothing for Helm's own input (it carries the mark), for Escape
/// (that is Stop) and for keys that write nothing by themselves (Shift, volume).
pub fn input_kind(message: u32, key: u32, own: bool, held: bool) -> Option<&'static str> {
    if own {
        return None;
    }
    match message {
        0x100 | 0x104 => (!matches!(key, 0x1B | 0x10..=0x12 | 0x14 | 0x5B | 0x5C | 0x90 | 0x91 | 0xA0..=0xB7)).then_some("key"),
        0x201 | 0x204 | 0x207 | 0x20B => Some("click"),
        0x20A | 0x20E => Some("scroll"),
        0x200 if held => Some("drag"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    const PLAN: &str = "Which beds?\n\n\nWhich seeds?\n\n\nWho waters?\n\n\n";

    #[test]
    fn a_point_on_an_empty_line_is_on_that_line() {
        // As Edge draws it: three lines of 30, the second one empty.
        let text = "Plant the tulips\n\nCut the hedge";
        let row = |i: usize| text[..i.min(text.len())].matches('\n').count() as f64;
        let place = |i: usize| (i <= text.len()).then(|| Rect { x: 0.0, y: 215.0 + 30.0 * row(i), w: 11.0, h: 24.0 });
        for named in [0, 16, 18, text.len()] {
            assert_eq!(on_row(text.len(), named, 257.0, place), 17);
        }
        assert_eq!(on_row(text.len(), 4, 220.0, place), 4);
        // Between two lines, under the last one, or an app that does not say: as named.
        assert_eq!(on_row(text.len(), 4, 242.0, place), 4);
        assert_eq!(on_row(text.len(), 4, 900.0, place), 4);
        assert_eq!(on_row(text.len(), 4, 257.0, |_| None), 4);
    }

    #[test]
    fn a_spot_is_found_again_by_what_stands_around_it() {
        let at = PLAN.find("Which seeds?").unwrap() + 13;
        let spot = TextSpot::new(&wide(PLAN), at);
        let above = |now: &str| spot.find(&wide(now)).map(|i| now[..i].trim_end().lines().last().unwrap_or("").to_string());
        assert_eq!(above(PLAN).as_deref(), Some("Which seeds?"));
        assert_eq!(above(&PLAN.replace("beds?\n", "beds?\nThe two by the pond, and later the long one behind the shed")).as_deref(), Some("Which seeds?"));
        assert_eq!(above(&PLAN.replace("waters?\n", "waters?\nThe neighbour")).as_deref(), Some("Which seeds?"));
        assert_eq!(above("Something else altogether, and nothing of the old plan is left in it."), None);
        // Two places that look the same are one too many.
        assert_eq!(above(&format!("X{PLAN}{PLAN}X")), None);
    }

    #[test]
    fn a_spot_among_the_same_words_is_never_guessed() {
        let same = "The same words again. ".repeat(30);
        let spot = TextSpot::new(&wide(&same), 220);
        assert_eq!(spot.find(&wide(&same)), Some(220));
        assert_eq!(spot.find(&wide(&format!("New. {same}"))), Some(225));
        assert_eq!(spot.find(&wide(&format!("New. {same} Old."))), None);
        assert_eq!(TextSpot::new(&[], 9).find(&[]), Some(0));
    }

    #[test]
    fn knows_its_own_words_in_the_apps_letters() {
        assert!(as_sent("5551234567", "(555) 123-4567") && as_sent("ab12", "AB12") && as_sent("red\nblue", "red\r\nblue"));
        assert!(!as_sent("iphone", "iPhone") && !as_sent("i am", "I am") && !as_sent("12", "13"));
        assert!(corrected("teh plan for spring", "the plan for spring") && corrected("teh", "the"));
        assert!(!corrected("Hello there", "") && !corrected("cd tulips", "Last login on tty1 and much more"));
        assert!(arriving("red tulips by the gate", "red tulips by") && arriving("red", "") && !arriving("red", "red") && !arriving("red", "rad"));
    }

    #[test]
    fn reads_back_only_what_was_typed() {
        let typed = |old: &str, r, now: &str| written(&wide(old), r, &wide(now)).map(|(a, b)| now[a..b].to_string());
        assert_eq!(typed("ab\ncd", (3, 3), "ab\nXcd").as_deref(), Some("X"));
        assert_eq!(typed("ab cd", (3, 5), "ab new").as_deref(), Some("new"));
        assert_eq!(typed("ab cd", (3, 3), "zz"), None);
        assert_eq!(typed("ab cd", (3, 3), "Xb Ycd"), None);
    }

    fn way(selected: &'static str, line: &'static str, one_line: bool, by_spot: bool, chose_all: bool, typing: bool) -> Option<&'static str> {
        in_the_way(&Before { selected, line, one_line, by_spot, chose_all, typing }).map(|(code, _)| code)
    }

    #[test]
    fn never_types_over_what_nobody_named() {
        // Selected words in a longer text.
        assert_eq!(way("roses", "red roses", false, false, false, true), Some("TEXT_SELECTED"));
        assert_eq!(way("roses", "red roses", false, true, false, false), Some("TEXT_SELECTED"));
        // The person's own select-all, and an address bar that offers its text.
        assert_eq!(way("red roses", "red roses", false, false, true, true), None);
        assert_eq!(way("example.org", "example.org", true, false, false, true), None);
        // After a click on a spot of a picture neither counts.
        assert_eq!(way("red roses", "red roses", true, true, true, true), Some("TEXT_SELECTED"));
        assert_eq!(way("", "red roses", false, true, false, true), Some("TEXT_ON_LINE"));
        // A key that takes something away needs a selection to do harm; an empty line and a field by name are free.
        assert_eq!(way("", "red roses", false, true, false, false), None);
        assert_eq!(way(" ", "  ", false, true, false, true), None);
        assert_eq!(way("", "red roses", false, false, false, true), None);
    }

    #[test]
    fn keys_that_take_something_away() {
        for k in ["delete", "Backspace", "ctrl+x", "cmd + v", "ctrl+shift+v", "shift+insert"] {
            assert!(erases(k), "{k}");
        }
        for k in ["ctrl+c", "a", "enter", "left", "ctrl+a"] {
            assert!(!erases(k), "{k}");
        }
        assert!(selects_all("ctrl + A") && selects_all("cmd+a") && !selects_all("ctrl+shift+a"));
    }

    #[test]
    fn only_the_persons_own_input_counts() {
        for (message, key, kind) in [(0x100, 0x41, "key"), (0x104, 0x73, "key"), (0x100, 0x0D, "key"), (0x201, 0, "click"), (0x204, 0, "click"), (0x20A, 0, "scroll")] {
            assert_eq!(input_kind(message, key, false, false), Some(kind));
            assert_eq!(input_kind(message, key, true, true), None, "Helm's own");
        }
        assert_eq!(input_kind(0x200, 0, false, true), Some("drag"));
        assert_eq!(input_kind(0x200, 0, false, false), None, "the pointer alone");
        for key in [0x1B, 0x10, 0xA2, 0x5B, 0xAE] {
            assert_eq!(input_kind(0x100, key, false, false), None, "{key:x}");
        }
        assert_eq!(input_kind(0x101, 0x41, false, false), None);
    }
}
