// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ChatSurfacePresentation.swift
// (SingleEmojiMessagePresentation)
//! Whether a text is one emoji: one character as a reader sees it, which Unicode calls an emoji and which is drawn as one.

use unicode_properties::{EmojiStatus, UnicodeEmoji};
use unicode_segmentation::UnicodeSegmentation;

/// The text without the white space around it, when it is one emoji. "1" and "©" are emoji, but drawn as text unless
/// the emoji selector or the keycap follows.
pub fn single_emoji(text: &str) -> Option<&str> {
    let trimmed = text.trim();
    let mut graphemes = trimmed.graphemes(true);
    graphemes.next()?;
    if graphemes.next().is_some() {
        return None;
    }
    let emoji = trimmed.chars().any(UnicodeEmoji::is_emoji_char);
    let presented = trimmed
        .chars()
        .any(|c| presented_as_emoji(c) || c == '\u{FE0F}' || c == '\u{20E3}');
    (emoji && presented).then_some(trimmed)
}

/// Unicode's `Emoji_Presentation`: drawn as an emoji by default.
fn presented_as_emoji(c: char) -> bool {
    matches!(
        c.emoji_status(),
        EmojiStatus::EmojiPresentation
            | EmojiStatus::EmojiPresentationAndModifierBase
            | EmojiStatus::EmojiPresentationAndEmojiComponent
            | EmojiStatus::EmojiPresentationAndModifierAndEmojiComponent
    )
}

#[cfg(test)]
mod tests {
    use super::single_emoji;

    #[test]
    fn one_emoji_drawn_as_one_is_one() {
        for emoji in [
            "🔥",
            " 👍\n",
            "1\u{fe0f}\u{20e3}",
            "👨\u{200d}👩\u{200d}👧",
            "🇩🇰",
            "❤️",
        ] {
            assert_eq!(single_emoji(emoji), Some(emoji.trim()), "{emoji:?}");
        }
    }

    #[test]
    fn two_none_or_one_drawn_as_text_is_not() {
        for other in ["🔥🔥", "a", "1", "", "ok 👍", "©", ":party:"] {
            assert_eq!(single_emoji(other), None, "{other:?}");
        }
    }
}
