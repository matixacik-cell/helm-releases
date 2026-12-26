//! The words of the texts that the window's list cuts (the Mac's whole.swift). Pure: no Win32 here.

/// One text the window's list cuts, with all of its words.
#[derive(Clone, Debug, PartialEq)]
pub struct Whole {
    pub id: String,
    pub text: String,
    /// There is more of it before or after this part.
    pub before: bool,
    pub after: bool,
}

/// About two screens of an article in one piece, and all of them together.
pub const WHOLE_TEXT: usize = 4000;
pub const WHOLE_ALL: usize = 16000;

/// None when the list says all of it already. `area`: a document, of which `visible_from` is the part on screen.
pub fn whole_text(id: &str, source: &str, area: bool, visible_from: impl FnOnce() -> usize, left: usize) -> Option<Whole> {
    let all: Vec<u16> = source.encode_utf16().collect();
    if left == 0 || all.len() <= if area { 120 } else { 80 } {
        return None;
    }
    let most = WHOLE_TEXT.min(left);
    // A little before it as well: who masks this must see where a word or a number began.
    let mut from = if all.len() > most && area { visible_from().saturating_sub(200).min(all.len() - most) } else { 0 };
    let mut to = (from + most).min(all.len());
    // Never half a character.
    let second_half = |i: usize| i < all.len() && (0xDC00..0xE000).contains(&all[i]);
    if second_half(from) {
        from -= 1;
    }
    if second_half(to) {
        to += 1;
    }
    Some(Whole { id: id.into(), text: String::from_utf16_lossy(&all[from..to]), before: from > 0, after: to < all.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_words_of_a_long_text() {
        let words = "The hedge by the pond needs cutting before summer. ".repeat(200);
        let whole = |s: &str, area, from, left| whole_text("e1", s, area, || from, left);
        assert_eq!(whole("short", false, 0, 9000), None);
        assert_eq!(whole(&words[..100], true, 0, 9000), None);
        let line = whole(&words[..200], false, 0, 9000).unwrap();
        assert_eq!((line.text.as_str(), line.before, line.after), (&words[..200], false, false));
        let part = whole(&words, true, 2000, 9000).unwrap();
        assert_eq!((part.text.as_str(), part.before, part.after), (&words[1800..5800], true, true));
        assert_eq!(whole(&words, false, 0, 50).unwrap().text.len(), 50);
        assert_eq!(whole(&words, false, 0, 0), None);
        assert!(!whole(&format!("a{}", "\u{1F337}".repeat(3000)), false, 0, 9000).unwrap().text.contains('\u{FFFD}'));
    }
}
