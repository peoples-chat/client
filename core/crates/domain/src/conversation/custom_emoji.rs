// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/CustomEmoji.swift (CustomEmojiShortcode,
// CustomEmojiTag, CustomEmojiResolver.candidates)
//! NIP-30 custom emoji in a received message. The message names a picture with `["emoji", shortcode, url]`; in Marmot
//! that picture is an encrypted attachment of the same message whose locator is that url. The url is only a key: it is
//! never loaded.

use std::collections::HashSet;

use super::media::MediaAttachmentOutcome;
use crate::ipc::MessageTag;

/// The longest shortcode.
pub const SHORTCODE_LIMIT: usize = 64;
/// As long as an address of a picture may be, in UTF-16 units as the page counted it.
const URL_LIMIT: usize = 2048;

fn is_shortcode(raw: &str) -> bool {
    (1..=SHORTCODE_LIMIT).contains(&raw.len())
        && raw
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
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
}
