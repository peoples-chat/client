// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/ContentSanitizer.swift (the scalars `stripUnsafe` drops and the invisible ones)
// and whitenoise-mac/whitenoise-mac/Core/PeerDisplayText.swift (strippingBidiControls).
//! Which characters of text from other people are kept. One definition each, for every rule of this crate.

/// The characters that change the direction of the text around them: U+061C, U+200E, U+200F, U+202A to U+202E and
/// U+2066 to U+2069.
pub fn is_bidi_control(c: char) -> bool {
    matches!(
        c,
        '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

/// Unicode's format characters (category Cf).
pub fn is_format(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{0890}'..='\u{0891}'
            | '\u{08E2}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{110BD}'
            | '\u{110CD}'
            | '\u{13430}'..='\u{1343F}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

/// Letters that draw nothing: Hangul fillers and the blank Braille pattern.
pub fn is_blank_letter(c: char) -> bool {
    matches!(
        c,
        '\u{115F}' | '\u{1160}' | '\u{3164}' | '\u{FFA0}' | '\u{2800}'
    )
}

/// What never shows: a format character or a blank letter.
pub fn is_invisible(c: char) -> bool {
    is_format(c) || is_blank_letter(c)
}

/// Whether text keeps the character: no control character but newline, tab and return, which the caller collapses;
/// none that changes direction; no zero-width space, byte order mark, line separator or paragraph separator.
pub fn keeps_text(c: char) -> bool {
    if matches!(c, '\n' | '\t' | '\r') {
        return true;
    }
    !(c.is_control()
        || is_bidi_control(c)
        || matches!(c, '\u{200B}' | '\u{FEFF}' | '\u{2028}' | '\u{2029}'))
}
