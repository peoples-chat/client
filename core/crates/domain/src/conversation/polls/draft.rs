// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/PollPresentation.swift (the draft's
// rules) and Views/PollMessageViews.swift (PollComposerCopy)
//! A new poll as the user wrote it: what is sent of it, or what is wrong. MDK checks less: it takes options that differ
//! only in capitals, and text with controls in it.

use unicode_normalization::UnicodeNormalization;

use crate::error::PollIssue;

/// The fewest options a poll has, and the most.
pub const OPTIONS_MINIMUM: u32 = 2;
pub const OPTIONS_MAXIMUM: u32 = 10;
/// The longest question and option, in bytes of UTF-8.
pub const QUESTION_BYTES: usize = 1024;
pub const OPTION_BYTES: usize = 256;

fn is_line_break(character: char) -> bool {
    matches!(character, '\n'..='\r' | '\u{85}' | '\u{2028}' | '\u{2029}')
}

/// A control, or a mark that turns the text around.
fn is_dropped(character: char) -> bool {
    character.is_control()
        || matches!(
            character,
            '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
        )
}

/// A space separator (Unicode's `Zs`).
fn is_space(character: char) -> bool {
    matches!(
        character,
        ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{202f}' | '\u{205f}' | '\u{3000}'
    )
}

/// As MDK takes text: no controls, nothing that turns the text around, no space around it. Line breaks become spaces.
pub fn normalized(value: &str) -> String {
    let text: String = value
        .chars()
        .map(|character| {
            if is_line_break(character) {
                ' '
            } else {
                character
            }
        })
        .filter(|&character| !is_dropped(character))
        .collect();
    text.trim_matches(is_space).to_owned()
}

/// The same but for capitals and accents. Only the accents of Latin, Greek and Cyrillic: elsewhere marks are vowels.
fn folded(text: &str) -> String {
    text.nfd()
        .filter(|character| !('\u{300}'..='\u{36f}').contains(character))
        .collect::<String>()
        .to_lowercase()
}

/// The question and the options that are sent, or what is wrong. Options that are left blank do not count.
pub fn checked(question: &str, options: &[String]) -> Result<(String, Vec<String>), PollIssue> {
    let question = normalized(question);
    if question.is_empty() {
        return Err(PollIssue::MissingQuestion);
    }
    if question.len() > QUESTION_BYTES {
        return Err(PollIssue::QuestionTooLong);
    }
    let options: Vec<String> = options
        .iter()
        .map(|option| normalized(option))
        .filter(|option| !option.is_empty())
        .collect();
    let count = options.len();
    if count < OPTIONS_MINIMUM as usize {
        return Err(PollIssue::TooFewOptions);
    }
    if count > OPTIONS_MAXIMUM as usize {
        return Err(PollIssue::TooManyOptions);
    }
    if options.iter().any(|option| option.len() > OPTION_BYTES) {
        return Err(PollIssue::OptionTooLong);
    }
    let mut seen = std::collections::HashSet::new();
    if !options.iter().all(|option| seen.insert(folded(option))) {
        return Err(PollIssue::DuplicateOption);
    }
    Ok((question, options))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(labels: &[&str]) -> Vec<String> {
        labels.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn text_loses_its_controls_and_its_spaces_around_and_lines_become_spaces() {
        assert_eq!(normalized("  Where?\u{a0}"), "Where?");
        assert_eq!(normalized("one\ntwo\r\nthree"), "one two  three");
        assert_eq!(normalized("a\u{202e}b\u{200f}c\u{7}"), "abc");
        assert_eq!(normalized("\u{3000}x\u{2003}"), "x");
        assert_eq!(normalized("\u{2028}"), "");
    }

    #[test]
    fn a_poll_has_a_question_and_two_to_ten_options_that_differ() {
        assert_eq!(
            checked(" Lunch? ", &options(&["Pizza", " ", "Soup "])),
            Ok(("Lunch?".to_owned(), options(&["Pizza", "Soup"])))
        );
        assert_eq!(
            checked(" \n", &options(&["a", "b"])),
            Err(PollIssue::MissingQuestion)
        );
        assert_eq!(
            checked("q", &options(&["a", "  "])),
            Err(PollIssue::TooFewOptions)
        );
        let eleven: Vec<String> = (0..11).map(|n| n.to_string()).collect();
        assert_eq!(checked("q", &eleven), Err(PollIssue::TooManyOptions));
        assert!(checked("q", &eleven[..10]).is_ok());
        // Capitals and the accents of Latin, Greek and Cyrillic make no other option.
        for same in [["Café", "cafe"], ["ΆΛΦΑ", "αλφα"], ["Ёлка", "елка"]] {
            assert_eq!(
                checked("q", &options(&same)),
                Err(PollIssue::DuplicateOption),
                "{same:?}"
            );
        }
        // Elsewhere a mark is a vowel.
        assert!(checked("q", &options(&["कि", "क"])).is_ok());
    }

    #[test]
    fn lengths_are_bytes() {
        let question = "é".repeat(QUESTION_BYTES / 2);
        assert!(checked(&question, &options(&["a", "b"])).is_ok());
        assert_eq!(
            checked(&format!("{question}x"), &options(&["a", "b"])),
            Err(PollIssue::QuestionTooLong)
        );
        let option = "é".repeat(OPTION_BYTES / 2);
        assert!(checked("q", &options(&[&option, "b"])).is_ok());
        assert_eq!(
            checked("q", &options(&[&format!("{option}x"), "b"])),
            Err(PollIssue::OptionTooLong)
        );
    }
}
