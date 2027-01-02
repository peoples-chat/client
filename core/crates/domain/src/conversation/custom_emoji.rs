// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/CustomEmoji.swift (CustomEmojiShortcode,
// CustomEmojiTag, CustomEmojiResolver.candidates)
//! NIP-30 custom emoji in a received message. The message names a picture with `["emoji", shortcode, url]`; in Marmot
//! that picture is an encrypted attachment of the same message whose locator is that url. The url is only a key: it is
//! never loaded. The core cuts the text where it draws a picture, so the page draws runs and reads no tag.

use std::collections::HashSet;

use serde::Serialize;
use specta::Type;

use super::media::MediaAttachmentOutcome;
use crate::ipc::MessageTag;

/// The longest shortcode.
pub const SHORTCODE_LIMIT: usize = 64;
/// As long as an address of a picture may be, in UTF-16 units as the page counted it.
const URL_LIMIT: usize = 2048;

fn is_shortcode(raw: &str) -> bool {
    (1..=SHORTCODE_LIMIT).contains(&raw.len()) && raw.chars().all(is_shortcode_character)
}

/// What JavaScript's `trim` takes off: white space, and the byte order mark.
fn is_trimmed(text: &str) -> bool {
    text.trim_matches(|character: char| character.is_whitespace() || character == '\u{feff}')
        == text
}

/// One `emoji` tag.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EmojiTag<'a> {
    pub shortcode: &'a str,
    pub url: &'a str,
}

/// `["emoji", shortcode, url]` and perhaps a set's address. Anything else is not one.
pub fn emoji_tag(tag: &MessageTag) -> Option<EmojiTag<'_>> {
    let values = &tag.values;
    if !(3..=4).contains(&values.len()) || values[0] != "emoji" {
        return None;
    }
    let (shortcode, url) = (values[1].as_str(), values[2].as_str());
    let fits = !url.is_empty() && url.encode_utf16().count() <= URL_LIMIT;
    (is_shortcode(shortcode) && fits && is_trimmed(url)).then_some(EmojiTag { shortcode, url })
}

/// The tags that are good, in order. The first for a shortcode counts, even when it names no attachment.
pub fn emoji_tags(tags: &[MessageTag]) -> Vec<EmojiTag<'_>> {
    let mut seen = HashSet::new();
    tags.iter()
        .filter_map(emoji_tag)
        .filter(|tag| seen.insert(tag.shortcode))
        .collect()
}

/// Each shortcode whose picture is among the message's attachments, with that attachment's place, in the order of the
/// tags. The others stay text.
pub fn pictures<'a>(
    tags: &'a [MessageTag],
    media: &[MediaAttachmentOutcome],
) -> Vec<(&'a str, usize)> {
    if media.is_empty() {
        return Vec::new();
    }
    emoji_tags(tags)
        .into_iter()
        .filter_map(|EmojiTag { shortcode, url }| {
            media
                .iter()
                .position(|outcome| match outcome {
                    MediaAttachmentOutcome::Accepted { reference, .. } => {
                        reference.media_type.to_lowercase().starts_with("image/")
                            && reference
                                .locators
                                .iter()
                                .any(|locator| locator.value == url)
                    }
                    MediaAttachmentOutcome::Rejected { .. } => false,
                })
                .map(|index| (shortcode, index))
        })
        .collect()
}

/// A piece of a text that draws custom emoji.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TextRun {
    Text {
        text: String,
    },
    /// `:shortcode:`, drawn as the message's attachment at `attachment`.
    Emoji {
        shortcode: String,
        #[specta(type = u32)]
        attachment: usize,
    },
}

fn is_shortcode_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_' || character == '-'
}

/// The text cut at each `:shortcode:` that has a picture, from left to right; `None` when it has none, and then the
/// text is drawn as any other. One that has no picture does not use up its last colon, so `:a:b:` still finds `:b:`.
pub fn runs(text: &str, pictures: &[(&str, usize)]) -> Option<Vec<TextRun>> {
    if pictures.is_empty() || !text.contains(':') {
        return None;
    }
    let characters: Vec<char> = text.chars().collect();
    let piece = |from: usize, to: usize| characters[from..to].iter().collect::<String>();
    let mut runs = Vec::new();
    let (mut cursor, mut index) = (0, 0);
    while index < characters.len() {
        if characters[index] != ':' {
            index += 1;
            continue;
        }
        let mut end = index + 1;
        while end < characters.len()
            && end - index - 1 <= SHORTCODE_LIMIT
            && is_shortcode_character(characters[end])
        {
            end += 1;
        }
        let name = piece(index + 1, end);
        let picture = pictures.iter().find(|(shortcode, _)| *shortcode == name);
        match picture {
            Some(&(_, attachment)) if end < characters.len() && characters[end] == ':' => {
                if index > cursor {
                    runs.push(TextRun::Text {
                        text: piece(cursor, index),
                    });
                }
                runs.push(TextRun::Emoji {
                    shortcode: name,
                    attachment,
                });
                cursor = end + 1;
                index = end + 1;
            }
            _ => index += 1,
        }
    }
    if !runs.iter().any(|run| matches!(run, TextRun::Emoji { .. })) {
        return None;
    }
    if cursor < characters.len() {
        runs.push(TextRun::Text {
            text: piece(cursor, characters.len()),
        });
    }
    Some(runs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(values: &[&str]) -> MessageTag {
        MessageTag {
            values: values.iter().map(ToString::to_string).collect(),
        }
    }

    #[test]
    fn a_tag_is_a_shortcode_and_an_address_and_perhaps_a_set() {
        let good = tag(&["emoji", "party_parrot-2", "https://x/a.png"]);
        assert_eq!(
            emoji_tag(&good),
            Some(EmojiTag {
                shortcode: "party_parrot-2",
                url: "https://x/a.png"
            })
        );
        assert!(emoji_tag(&tag(&["emoji", "a", "u", "30030:pk:set"])).is_some());
        for bad in [
            tag(&["emoji", "a"]),
            tag(&["emoji", "a", "u", "set", "more"]),
            tag(&["e", "a", "u"]),
            tag(&["emoji", "", "u"]),
            tag(&["emoji", "a b", "u"]),
            tag(&["emoji", "ä", "u"]),
            tag(&["emoji", &"a".repeat(SHORTCODE_LIMIT + 1), "u"]),
            tag(&["emoji", "a", ""]),
            tag(&["emoji", "a", " u"]),
            tag(&["emoji", "a", "u\u{feff}"]),
            tag(&["emoji", "a", &"u".repeat(URL_LIMIT + 1)]),
        ] {
            assert_eq!(emoji_tag(&bad), None, "{:?}", bad.values);
        }
        assert!(emoji_tag(&tag(&["emoji", &"a".repeat(SHORTCODE_LIMIT), "u"])).is_some());
    }

    #[test]
    fn the_first_tag_of_a_shortcode_counts() {
        let tags = [
            tag(&["emoji", "a", "first"]),
            tag(&["emoji", "b", "other"]),
            tag(&["emoji", "a", "second"]),
        ];
        let urls: Vec<_> = emoji_tags(&tags).iter().map(|tag| tag.url).collect();
        assert_eq!(urls, ["first", "other"]);
    }

    fn text(text: &str) -> TextRun {
        TextRun::Text {
            text: text.to_owned(),
        }
    }

    fn emoji(shortcode: &str, attachment: usize) -> TextRun {
        TextRun::Emoji {
            shortcode: shortcode.to_owned(),
            attachment,
        }
    }

    #[test]
    fn a_text_is_cut_at_each_shortcode_with_a_picture_from_left_to_right() {
        let known = [("a", 0), ("b", 2)];
        assert_eq!(
            runs("x :a: y :b:", &known),
            Some(vec![text("x "), emoji("a", 0), text(" y "), emoji("b", 2)])
        );
        // One that has no picture leaves its last colon to the next.
        assert_eq!(runs(":c:b:", &known), Some(vec![text(":c"), emoji("b", 2)]));
        assert_eq!(
            runs("::a::", &known),
            Some(vec![text(":"), emoji("a", 0), text(":")])
        );
        assert_eq!(
            runs("ä :a: ö", &known),
            Some(vec![text("ä "), emoji("a", 0), text(" ö")])
        );
    }

    #[test]
    fn a_text_without_a_shortcode_that_has_a_picture_is_no_runs() {
        let known = [("a", 0)];
        assert_eq!(runs("no :a: here", &[]), None);
        assert_eq!(runs("no :b: here", &known), None);
        assert_eq!(runs("no a here", &known), None);
        assert_eq!(runs("", &known), None);
        // The longest shortcode is found.
        let long = "a".repeat(SHORTCODE_LIMIT);
        assert_eq!(
            runs(&format!(":{long}:"), &[(&long, 0)]),
            Some(vec![emoji(&long, 0)])
        );
    }
}
