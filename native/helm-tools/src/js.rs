//! The JavaScript behaviour the .mjs tools rely on, so both give the same results.

use serde_json::Value;
use std::borrow::Cow;

/// What JavaScript's trim and \s count as white space (not the same set as Rust's).
pub fn js_space(c: char) -> bool {
    matches!(c as u32, 9..=13 | 32 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

/// String.prototype.trim
pub fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// Number(string)
pub fn number(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    if t.len() > 2 && t.as_bytes()[0] == b'0' {
        let radix = match t.as_bytes()[1] {
            b'x' | b'X' => 16,
            b'o' | b'O' => 8,
            b'b' | b'B' => 2,
            _ => 0,
        };
        if radix != 0 {
            let mut value = 0f64;
            for c in t[2..].chars() {
                match c.to_digit(radix) {
                    Some(d) => value = value * radix as f64 + d as f64,
                    None => return f64::NAN,
                }
            }
            return value;
        }
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust also reads "inf" and "nan"; JavaScript does not.
    if !t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.' | b'e' | b'E')) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// How JSON.stringify sends a number: NaN and Infinity become null.
pub fn number_value(n: f64) -> Value {
    if !n.is_finite() {
        Value::Null
    } else if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        Value::from(n as i64)
    } else {
        Value::from(n)
    }
}

fn float_text(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    let a = v.abs();
    if !(1e-6..1e21).contains(&a) {
        let s = format!("{v:e}");
        return match s.find("e-") {
            Some(_) => s,
            None => s.replacen('e', "e+", 1),
        };
    }
    format!("{v}")
}

const SAFE_INT: u64 = 9_007_199_254_740_992;

fn number_text(n: &serde_json::Number) -> String {
    if let Some(i) = n.as_i64() {
        if i.unsigned_abs() <= SAFE_INT {
            return i.to_string();
        }
    } else if let Some(u) = n.as_u64() {
        if u <= SAFE_INT {
            return u.to_string();
        }
    }
    float_text(n.as_f64().unwrap_or(0.0))
}

fn write(v: &Value, depth: usize, out: &mut String) {
    let line = |out: &mut String, depth: usize| {
        out.push('\n');
        for _ in 0..depth {
            out.push_str("  ");
        }
    };
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&number_text(n)),
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap_or_default()),
        Value::Array(items) if items.is_empty() => out.push_str("[]"),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                line(out, depth + 1);
                write(item, depth + 1, out);
            }
            line(out, depth);
            out.push(']');
        }
        Value::Object(map) if map.is_empty() => out.push_str("{}"),
        Value::Object(map) => {
            out.push('{');
            for (i, (key, item)) in map.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                line(out, depth + 1);
                out.push_str(&serde_json::to_string(key).unwrap_or_default());
                out.push_str(": ");
                write(item, depth + 1, out);
            }
            line(out, depth);
            out.push('}');
        }
    }
}

/// JSON.stringify(value, null, 2)
pub fn stringify(v: &Value) -> String {
    let mut out = String::new();
    write(v, 0, &mut out);
    out
}

fn hex4(b: &[u8]) -> Option<u16> {
    if b.len() < 4 {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(&b[..4]).ok()?, 16).ok()
}

/// JavaScript can send half a surrogate pair (text cut at a length limit), which JSON parsers in Rust
/// refuse. Such an escape becomes U+FFFD, which is also what JavaScript prints for it.
pub fn repair_surrogates(json: &str) -> Cow<'_, str> {
    let b = json.as_bytes();
    let mut out: Option<String> = None;
    let mut copied = 0;
    let mut i = 0;
    while i + 1 < b.len() {
        if b[i] != b'\\' {
            i += 1;
            continue;
        }
        if b[i + 1] != b'u' {
            i += 2;
            continue;
        }
        let Some(unit) = hex4(&b[i + 2..]) else {
            i += 2;
            continue;
        };
        let paired = (0xD800..0xDC00).contains(&unit) && b.get(i + 6) == Some(&b'\\') && b.get(i + 7) == Some(&b'u') && matches!(b.get(i + 8..).and_then(hex4), Some(0xDC00..=0xDFFF));
        if paired {
            i += 12;
        } else if (0xD800..0xE000).contains(&unit) {
            let s = out.get_or_insert_with(String::new);
            s.push_str(&json[copied..i]);
            s.push_str("\\ufffd");
            i += 6;
            copied = i;
        } else {
            i += 6;
        }
    }
    match out {
        Some(mut s) => {
            s.push_str(&json[copied..]);
            Cow::Owned(s)
        }
        None => Cow::Borrowed(json),
    }
}

/// Buffer.from(text, 'base64'): skips what is not base64, accepts the URL-safe alphabet.
pub fn base64(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut buf, mut bits) = (0u32, 0u32);
    for &c in text.as_bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn number_reads_like_javascript() {
        for (text, want) in [("12", 12.0), (" 5 ", 5.0), ("", 0.0), ("1e3", 1000.0), (".5", 0.5), ("5.", 5.0), ("+5", 5.0), ("-2", -2.0), ("0x10", 16.0), ("0b11", 3.0), ("0o7", 7.0)] {
            assert_eq!(number(text), want, "{text}");
        }
        for text in ["abc", "1px", "nan", "NaN", "inf", "infinity", "1_000", "e5", "0xg", "-0x10"] {
            assert!(number(text).is_nan(), "{text}");
        }
        assert_eq!(number("Infinity"), f64::INFINITY);
    }

    #[test]
    fn stringify_matches_json_stringify() {
        assert_eq!(stringify(&json!({"a": 1.0, "b": [], "c": {}, "d": [1, {"e": null}]})), "{\n  \"a\": 1,\n  \"b\": [],\n  \"c\": {},\n  \"d\": [\n    1,\n    {\n      \"e\": null\n    }\n  ]\n}");
        assert_eq!(stringify(&json!(1e21)), "1e+21");
        assert_eq!(stringify(&json!(1.5e-7)), "1.5e-7");
        assert_eq!(stringify(&json!(1500000.0)), "1500000");
        assert_eq!(stringify(&json!(0.1)), "0.1");
    }

    #[test]
    fn keeps_key_order() {
        let v: Value = serde_json::from_str(r#"{"z":1,"a":2}"#).unwrap();
        assert_eq!(stringify(&v), "{\n  \"z\": 1,\n  \"a\": 2\n}");
    }

    #[test]
    fn repairs_only_lone_surrogates() {
        let e = |hex: &str| format!("\\u{hex}");
        let q = |inner: String| format!("\"{inner}\"");
        let bad = e("fffd");
        assert_eq!(repair_surrogates(&q(e("d83d"))), q(bad.clone()));
        assert_eq!(repair_surrogates(&q(format!("a{}b", e("dc00")))), q(format!("a{bad}b")));
        let pair = format!("{}{}", e("d83d"), e("de00"));
        assert_eq!(repair_surrogates(&q(pair.clone())), q(pair));
        let literal = format!("\\{}", e("d83d"));
        assert_eq!(repair_surrogates(&q(literal.clone())), q(literal));
        assert_eq!(repair_surrogates(&q(format!("{}\\n", e("d83d")))), q(format!("{bad}\\n")));
    }

    #[test]
    fn decodes_base64() {
        assert_eq!(base64("aGVsbG8="), b"hello");
        assert_eq!(base64("aGVs\nbG8"), b"hello");
        assert_eq!(base64("-_-_"), base64("+/+/"));
    }
}
