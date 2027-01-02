// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryPresentation.swift (the links) and
// whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryView.swift (SharedMediaLibraryViewModel: the scan of the messages)
//! The links of a chat's messages, for its shared media library: read where they are stored, from the newest message, as
//! the searches read them.

use std::collections::HashSet;

use marmot_app::{TimelineMessageQuery, TimelinePage};
use serde::Serialize;
use specta::Type;
use url::Url;

use super::{CHAT_MESSAGE_KIND, SearchError, SearchTurn, each_page};
use crate::{conversation::withheld::Withheld, ipc::redact};

/// Messages the scan reads at most; it says so when it stops before the oldest.
pub const SCAN_MESSAGE_LIMIT: usize = 2000;
/// A longer link is none.
const MAX_LINK_LENGTH: usize = 2048;
/// What is shown of a link, in characters, the ellipsis included.
const DISPLAY_LENGTH: usize = 120;

/// A link of a message.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SharedLink {
    /// `<message>#<link in lower case>`: a link is listed once for each message.
    pub id: String,
    pub message_id_hex: String,
    /// As it was written, without the punctuation around it.
    pub url: String,
    /// One line, at most 120 characters.
    pub display: String,
    #[specta(type = u32)]
    pub timeline_at: u64,
    /// An `xn--` host, which can look like another one: the question before it opens says so.
    pub internationalized_host: bool,
}
redact!(SharedLink);

/// The links of a chat, newest first.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SharedLinks {
    pub links: Vec<SharedLink>,
    /// When the scan stopped before the oldest message: the number of messages it reads at most, for saying so.
    #[specta(type = Option<u32>)]
    pub truncated_at: Option<usize>,
}
redact!(SharedLinks);

/// UTF-16 units, as the length of a link was counted where it was written.
fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// A word cleaned into a link, or none: wrapping punctuation goes, and a scheme in the middle of a word, as in
/// `[x](https://…)`, starts it. Only http and https, with a host, and not longer than 2048 characters.
pub fn normalized_link(raw: &str) -> Option<String> {
    if length(raw) > MAX_LINK_LENGTH {
        return None;
    }
    let mut value = raw.trim_start_matches(['(', '[', '{', '<', '"', '\'']);
    let lowered = value.to_ascii_lowercase();
    let scheme = [lowered.find("http://"), lowered.find("https://")]
        .into_iter()
        .flatten()
        .min();
    if let Some(at) = scheme.filter(|at| *at > 0) {
        value = &value[at..];
    }
    let value =
        value.trim_end_matches([')', '.', ',', ';', ':', '!', '?', ']', '}', '"', '\'', '>']);
    let lowered = value.to_ascii_lowercase();
    if !(lowered.starts_with("http://") || lowered.starts_with("https://")) {
        return None;
    }
    let url = Url::parse(value).ok()?;
    url.host_str().filter(|host| !host.is_empty())?;
    Some(value.to_owned())
}

/// One line without what nobody sees, at most 120 characters: the last one an ellipsis when it was longer.
fn display(url: &str) -> String {
    let line = pc_rules::shown_text::text_run(url)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let characters: Vec<char> = line.chars().collect();
    if characters.len() <= DISPLAY_LENGTH {
        return line;
    }
    let mut shown: String = characters[..DISPLAY_LENGTH - 1].iter().collect();
    shown.push('…');
    shown
}

/// The http(s) links of one message, each once.
fn links_of(
    message_id_hex: &str,
    text: &str,
    timeline_at: u64,
    seen: &mut HashSet<String>,
) -> Vec<SharedLink> {
    text.split_whitespace()
        .filter_map(normalized_link)
        .filter_map(|url| {
            let id = format!("{message_id_hex}#{}", url.to_lowercase());
            if !seen.insert(id.clone()) {
                return None;
            }
            // `normalized_link` parsed it.
            let host = Url::parse(&url)
                .ok()
                .and_then(|parsed| parsed.host_str().map(str::to_lowercase))
                .unwrap_or_default();
            Some(SharedLink {
                id,
                message_id_hex: message_id_hex.to_owned(),
                display: display(&url),
                timeline_at,
                internationalized_host: host.contains("xn--"),
                url,
            })
        })
        .collect()
}

/// The links of the chat's messages the account sees, newest first, from the newest 2000 of them. Deleted messages and
/// other rows than chat messages have none.
pub fn shared_links<E>(
    mut read: impl FnMut(TimelineMessageQuery) -> Result<TimelinePage, E>,
    turn: &SearchTurn,
    group_id_hex: &str,
    withheld: &Withheld,
) -> Result<SharedLinks, SearchError<E>> {
    let mut links = Vec::new();
    let mut seen = HashSet::new();
    let mut scanned = 0;
    let mut truncated_at = None;
    each_page(&mut read, turn, group_id_hex, None, |page| {
        let shown = page.messages.iter().rev().filter(|record| {
            !withheld.hides(&record.group_id_hex, &record.message_id_hex, &record.sender)
        });
        for record in shown {
            scanned += 1;
            if record.kind == CHAT_MESSAGE_KIND && !record.deleted {
                links.extend(links_of(
                    &record.message_id_hex,
                    &record.plaintext,
                    record.timeline_at,
                    &mut seen,
                ));
            }
        }
        if page.has_more_before && scanned >= SCAN_MESSAGE_LIMIT {
            truncated_at = Some(SCAN_MESSAGE_LIMIT);
            return false;
        }
        true
    })?;
    Ok(SharedLinks {
        links,
        truncated_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_is_a_link_without_the_punctuation_around_it() {
        let link = |raw: &str| normalized_link(raw);
        assert_eq!(
            link("(https://example.com/a)."),
            Some("https://example.com/a".into())
        );
        assert_eq!(
            link("[x](https://example.com)"),
            Some("https://example.com".into())
        );
        assert_eq!(
            link("HTTP://Example.com"),
            Some("HTTP://Example.com".into())
        );
        assert_eq!(link("ftp://example.com"), None);
        assert_eq!(link("https://"), None);
        assert_eq!(link("example.com"), None);
        let long = format!("https://example.com/{}", "a".repeat(2048));
        assert_eq!(link(&long), None);
    }

    #[test]
    fn each_link_of_a_message_is_listed_once_and_says_a_host_in_another_script() {
        let mut seen = HashSet::new();
        let found = links_of(
            "aa",
            "see https://example.com and HTTPS://EXAMPLE.COM or https://bücher.example",
            7,
            &mut seen,
        );
        assert_eq!(
            found
                .iter()
                .map(|link| link.url.as_str())
                .collect::<Vec<_>>(),
            ["https://example.com", "https://bücher.example"]
        );
        assert_eq!(found[0].id, "aa#https://example.com");
        assert!(!found[0].internationalized_host);
        assert!(found[1].internationalized_host);
        assert_eq!(found[1].timeline_at, 7);
    }

    #[test]
    fn a_long_link_is_shown_in_120_characters() {
        let url = format!("https://example.com/{}", "a".repeat(200));
        let shown = display(&url);
        assert_eq!(shown.chars().count(), 120);
        assert!(shown.ends_with('…'));
        assert_eq!(display("https://example.com"), "https://example.com");
    }
}
