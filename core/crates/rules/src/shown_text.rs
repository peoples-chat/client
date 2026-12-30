// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (textRun, relayDisplayLine) and the
// measuring that MarkdownMessageModel.swift and MessageLinkPolicy.swift do with it.
//! What others wrote, made safe to show in a message, and measured as a reader counts it.

use unicode_segmentation::UnicodeSegmentation;

use crate::chars::{is_invisible, keeps_text};

/// How many code points one character a reader sees may have before the text is cut by code points instead.
pub const SCALAR_BUDGET: usize = 8;

/// Without what hides or turns around the text beside it.
pub fn text_run(raw: &str) -> String {
    raw.chars().filter(|c| keeps_text(*c)).collect()
}

/// The beginning of a text: `count` characters as a reader sees them, and whether something was left out.
pub struct Prefix<'a> {
    pub text: &'a str,
    pub count: usize,
    pub cut: bool,
}

/// The first `max` characters as a reader sees them.
pub fn grapheme_prefix(text: &str, max: usize) -> Prefix<'_> {
    let mut count = 0;
    for (index, _) in text.grapheme_indices(true) {
        if count == max {
            return Prefix {
                text: &text[..index],
                count,
                cut: true,
            };
        }
        count += 1;
    }
    Prefix {
        text,
        count,
        cut: false,
    }
}

/// The last `count` characters as a reader sees them.
pub fn grapheme_suffix(text: &str, count: usize) -> &str {
    let start = text
        .grapheme_indices(true)
        .rev()
        .take(count)
        .last()
        .map_or(text.len(), |(index, _)| index);
    &text[start..]
}

/// The first `max` code points, and whether something was left out.
pub fn scalar_prefix(text: &str, max: usize) -> (&str, bool) {
    match text.char_indices().nth(max) {
        Some((index, _)) => (&text[..index], true),
        None => (text, false),
    }
}

/// With the middle left out when it is longer than `max` characters.
pub fn elided(text: &str, max: usize) -> String {
    if !grapheme_prefix(text, max).cut {
        return text.to_owned();
    }
    let head = max / 2;
    let tail = max.saturating_sub(head + 1);
    format!(
        "{}…{}",
        grapheme_prefix(text, head).text,
        grapheme_suffix(text, tail)
    )
}

/// One line of an address, which has no use for characters nobody sees. None when nothing is left.
pub fn address_line(raw: &str) -> Option<String> {
    let line = text_run(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let line: String = line.chars().filter(|c| !is_invisible(*c)).collect();
    (!line.is_empty()).then_some(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_measured_as_a_reader_counts_it() {
        let family = "👨‍👩‍👧";
        let text = format!("a{family}b");
        let two = grapheme_prefix(&text, 2);
        assert_eq!(
            (two.text, two.count, two.cut),
            (&text[..text.len() - 1], 2, true)
        );
        let all = grapheme_prefix(&text, 3);
        assert_eq!((all.text, all.count, all.cut), (text.as_str(), 3, false));
        assert!(grapheme_prefix("a", 0).cut);
        assert!(!grapheme_prefix("", 0).cut);
        assert_eq!(grapheme_suffix(&text, 2), &text[1..]);
        assert_eq!(grapheme_suffix("abc", 0), "");
        assert_eq!(scalar_prefix("aæb", 2), ("aæ", true));
        assert_eq!(scalar_prefix("ab", 2), ("ab", false));
    }

    #[test]
    fn a_long_text_keeps_its_ends() {
        assert_eq!(elided("abcdefghij", 10), "abcdefghij");
        assert_eq!(elided("abcdefghijk", 10), "abcde…hijk");
        assert_eq!(elided("abcdefghijk", 10).chars().count(), 10);
    }

    #[test]
    fn nothing_hides_in_what_is_shown() {
        assert_eq!(text_run("user\u{202e}txt.exe\u{200b}\u{7}"), "usertxt.exe");
        assert_eq!(text_run("a\tb\nc"), "a\tb\nc");
        assert_eq!(
            address_line(" a \u{2060}b\u{3164}\n c ").as_deref(),
            Some("a b c")
        );
        assert_eq!(address_line("\u{2060}\u{200b} "), None);
    }
}
