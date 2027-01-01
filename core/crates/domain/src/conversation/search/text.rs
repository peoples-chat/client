// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchText) and whitenoise-mac/whitenoise-mac/Core/PeerDisplayText.swift (strippingBidiControls)
//! How a query is cut into words, and the part of a message a result shows.

use serde::Serialize;
use specta::Type;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use super::fold;
use crate::ipc::redact;

/// Characters kept before the match.
const SNIPPET_LEAD: usize = 32;
/// The most of the match that is shown.
const SNIPPET_MATCH: usize = 96;
/// Characters kept after the match, or from the start when there is none.
const SNIPPET_TAIL: usize = 160;
const ELLIPSIS: &str = "…";

/// Letters, marks and digits make a word; everything else is between words.
fn is_word_character(character: char) -> bool {
    character.is_alphanumeric() || is_combining_mark(character)
}

/// The words of a query as it was typed, folded (`fold`). None when it has no letter or digit.
pub fn words(query: &str) -> Vec<String> {
    fold(query)
        .split(|character: char| !is_word_character(character))
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Text written in another direction can turn what is around it: a snippet has none of that.
fn is_bidi_control(character: char) -> bool {
    matches!(
        character,
        '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

/// The part of a message around its first match. Whoever shows it marks `match`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct Snippet {
    pub leading: String,
    #[serde(rename = "match")]
    pub matched: String,
    pub trailing: String,
}
redact!(Snippet);

/// Without case, accents or width, one character at a time, with the place of the character each came from.
fn folded(characters: &[char]) -> (Vec<char>, Vec<usize>) {
    let mut text = Vec::with_capacity(characters.len());
    let mut origins = Vec::with_capacity(characters.len());
    for (index, character) in characters.iter().enumerate() {
        let plain = std::iter::once(*character)
            .nfkd()
            .filter(|part| !is_combining_mark(*part))
            .flat_map(char::to_lowercase);
        for part in plain {
            text.push(part);
            origins.push(index);
        }
    }
    (text, origins)
}

fn find(haystack: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// One line: no direction controls, and a space for each run of line breaks and tabs.
fn one_line(text: &str) -> Vec<char> {
    let mut line = Vec::with_capacity(text.len());
    let mut breaking = false;
    for character in text
        .chars()
        .filter(|character| !is_bidi_control(*character))
    {
        if matches!(character, '\r' | '\n' | '\t') {
            if !breaking {
                line.push(' ');
            }
            breaking = true;
        } else {
            line.push(character);
            breaking = false;
        }
    }
    line
}

/// The first word's first place in `text`, found without case or accents, with 32 characters before it and 160 after,
/// and an ellipsis where something was left out. Without it, the start of the text.
pub fn snippet(text: &str, words: &[String]) -> Snippet {
    let characters = one_line(text);
    let (haystack, origins) = folded(&characters);
    let needle = words
        .first()
        .map(|word| folded(&word.chars().collect::<Vec<_>>()).0)
        .unwrap_or_default();
    let part = |from: usize, to: usize| characters[from..to].iter().collect::<String>();
    let Some(at) = find(&haystack, &needle) else {
        let shown = part(0, characters.len().min(SNIPPET_TAIL));
        let more = if characters.len() > SNIPPET_TAIL {
            ELLIPSIS
        } else {
            ""
        };
        return Snippet {
            leading: shown + more,
            matched: String::new(),
            trailing: String::new(),
        };
    };
    let start = origins[at];
    let end = origins[at + needle.len() - 1] + 1;
    let lead_start = start.saturating_sub(SNIPPET_LEAD);
    let tail_end = characters.len().min(end + SNIPPET_TAIL);
    let match_end = end.min(start + SNIPPET_MATCH);
    let left_out = |left: bool| if left { ELLIPSIS } else { "" };
    Snippet {
        leading: format!("{}{}", left_out(lead_start > 0), part(lead_start, start)),
        matched: part(start, match_end),
        trailing: format!(
            "{}{}{}",
            left_out(match_end < end),
            part(end, tail_end),
            left_out(tail_end < characters.len())
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snippet_of(text: &str, query: &str) -> Snippet {
        snippet(text, &words(query))
    }

    #[test]
    fn a_query_is_folded_and_cut_at_everything_that_is_no_letter_mark_or_digit() {
        assert_eq!(words("  Lunch, at NOON?! "), ["lunch", "at", "noon"]);
        assert_eq!(words("Café 42"), ["café", "42"]);
        assert_eq!(words("e\u{301}clair"), ["éclair"], "composed");
        assert_eq!(words("日本語"), ["日本語"]);
        assert!(words("   ").is_empty());
        assert!(words("?!… --").is_empty());
    }

    #[test]
    fn a_snippet_has_the_first_match_and_what_is_around_it_on_one_line() {
        let shown = snippet_of("Meet for\nlunch\tat noon", "lunch");
        assert_eq!(
            shown,
            Snippet {
                leading: "Meet for ".into(),
                matched: "lunch".into(),
                trailing: " at noon".into(),
            }
        );
        assert_eq!(snippet_of("a\r\n\r\nb lunch", "lunch").leading, "a b ");
        // Without case or accents, and as it was written.
        assert_eq!(snippet_of("Un CAFÉ noir", "cafe").matched, "CAFÉ");
        assert_eq!(snippet_of("Un cafe noir", "CAFÉ").matched, "cafe");
    }

    #[test]
    fn a_snippet_keeps_32_characters_before_the_match_and_160_after_and_says_what_it_left_out() {
        let text = format!("{} lunch {}", "a".repeat(40), "b".repeat(200));
        let shown = snippet_of(&text, "lunch");
        assert_eq!(shown.leading, format!("…{} ", "a".repeat(31)));
        assert_eq!(shown.matched, "lunch");
        assert_eq!(shown.trailing, format!(" {}…", "b".repeat(159)));
    }

    #[test]
    fn without_the_first_word_a_snippet_is_the_start_of_the_text() {
        let shown = snippet_of(&"x".repeat(200), "zzz");
        assert_eq!(shown.leading, format!("{}…", "x".repeat(160)));
        assert_eq!((shown.matched.as_str(), shown.trailing.as_str()), ("", ""));
        assert_eq!(snippet_of("short", "").leading, "short");
    }

    #[test]
    fn a_snippet_has_no_direction_controls() {
        let shown = snippet_of("evil\u{202E}txt.exe lunch", "lunch");
        assert_eq!(shown.leading, "eviltxt.exe ");
    }

    #[test]
    fn a_snippet_counts_characters_not_bytes() {
        let shown = snippet_of(&format!("{}lunch", "😀".repeat(40)), "lunch");
        assert_eq!(shown.leading, format!("…{}", "😀".repeat(32)));
        assert_eq!(shown.matched, "lunch");
    }
}
