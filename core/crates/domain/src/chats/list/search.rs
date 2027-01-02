// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/ChatList/ChatListSearchQuery.swift, as
// src/backend/chatListQuery.ts read it
//! What a search of the chat list asks MDK. Matching happens there and never in the app, so the rows on screen, the
//! count of select-all and the chats a bulk action runs on all come from the same query.

use std::{future::Future, time::Duration};

use serde::Serialize;
use specta::Type;
use unicode_segmentation::UnicodeSegmentation;

use super::query::{ChatListFilterNode, ChatListView, ChatListViewQuery};
use crate::{error::CommandError, ipc::redact, subscriptions::OpenError};

/// How often, and how long apart, the list is read while MDK still prepares it: about 16 seconds in all.
const READY_ATTEMPTS: u32 = 8;
const FIRST_WAIT: Duration = Duration::from_millis(250);
const LONGEST_WAIT: Duration = Duration::from_secs(4);

/// MDK answers `ChatPresentationNotReady` rather than with a part of the list while it still prepares it: reads again,
/// from a quarter of a second between two reads, twice as long each time up to four, and gives the last answer.
pub async fn until_ready<T, F, Fut>(mut read: F) -> Result<T, OpenError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, OpenError>>,
{
    let mut wait = FIRST_WAIT;
    let mut attempt = 1;
    loop {
        let answer = read().await;
        let not_ready = matches!(
            answer,
            Err(OpenError::Command(CommandError::ChatPresentationNotReady))
        );
        if !not_ready || attempt >= READY_ATTEMPTS {
            return answer;
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(LONGEST_WAIT);
        attempt += 1;
    }
}

/// MDK refuses more group ids in a query: results beyond them are counted, but not shown.
pub const MAX_SHOWN_MATCHES: usize = 500;
/// MDK allows 1024 bytes of text in a query, and the search text is in it twice.
pub const MAX_SEARCH_BYTES: usize = 512;

/// What a search found: the windows to open, of the chats and of the groups that were left among them. None when
/// nothing of that kind matched.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatSearchFound {
    pub chats: Option<ChatListViewQuery>,
    pub left: Option<ChatListViewQuery>,
    /// More matched than the windows show.
    pub truncated: bool,
}
redact!(ChatSearchFound);

impl ChatSearchFound {
    pub const NOTHING: Self = Self {
        chats: None,
        left: None,
        truncated: false,
    };

    /// From the ids each view's search found, in the list's order.
    pub fn of(chats: Vec<String>, left: Vec<String>) -> Self {
        Self {
            truncated: chats.len() + left.len() > MAX_SHOWN_MATCHES,
            chats: found(chats, ChatListView::Chats),
            left: found(left, ChatListView::Left),
        }
    }
}

/// The chats of `view` whose name, description or peer contains the text, or that have a visible message that does. For
/// `chat_list_ids`: a window refuses it. None for blank text, which is no search.
pub fn search_query(text: &str, view: ChatListView) -> Option<ChatListViewQuery> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let needle = truncated(trimmed, MAX_SEARCH_BYTES).to_owned();
    Some(ChatListViewQuery {
        view,
        filter: vec![
            ChatListFilterNode::Any {
                children: vec![1, 2],
            },
            ChatListFilterNode::Text {
                text: needle.clone(),
            },
            ChatListFilterNode::MessageText { text: needle },
        ],
    })
}

/// The window that shows what a search found: the first ids MDK takes.
fn found(mut ids: Vec<String>, view: ChatListView) -> Option<ChatListViewQuery> {
    if ids.is_empty() {
        return None;
    }
    ids.truncate(MAX_SHOWN_MATCHES);
    Some(ChatListViewQuery {
        view,
        filter: vec![ChatListFilterNode::GroupIds { group_ids: ids }],
    })
}

/// `text` cut to at most `limit` bytes of UTF-8, between two characters as the user sees them.
pub fn truncated(text: &str, limit: usize) -> &str {
    let mut end = 0;
    for grapheme in text.graphemes(true) {
        if end + grapheme.len() > limit {
            break;
        }
        end += grapheme.len();
    }
    &text[..end]
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn not_ready<T>() -> Result<T, OpenError> {
        Err(OpenError::Command(CommandError::ChatPresentationNotReady))
    }

    #[tokio::test(start_paused = true)]
    async fn the_list_is_read_again_while_mdk_prepares_it_for_about_sixteen_seconds() {
        let started = tokio::time::Instant::now();
        let mut reads = 0;
        let answer = until_ready(|| {
            reads += 1;
            let ready = reads == 3;
            async move { if ready { Ok(reads) } else { not_ready() } }
        })
        .await;
        assert_eq!(answer.ok(), Some(3));
        assert_eq!(started.elapsed(), Duration::from_millis(250 + 500));

        let started = tokio::time::Instant::now();
        let mut reads = 0;
        let answer: Result<(), _> = until_ready(|| {
            reads += 1;
            async { not_ready() }
        })
        .await;
        assert!(answer.is_err());
        assert_eq!(reads, 8);
        // 0.25 + 0.5 + 1 + 2 + 4 + 4 + 4 seconds.
        assert_eq!(started.elapsed(), Duration::from_millis(15_750));
    }

    #[tokio::test(start_paused = true)]
    async fn any_other_answer_is_given_at_once() {
        let mut reads = 0;
        let answer: Result<(), _> = until_ready(|| {
            reads += 1;
            async { Err(OpenError::Command(CommandError::ChatWindowClosed)) }
        })
        .await;
        assert!(answer.is_err());
        assert_eq!(reads, 1);
    }

    #[test]
    fn a_search_is_by_name_or_message_and_blank_text_is_none() {
        let query = search_query("  Astrid ", ChatListView::Chats).expect("a search");
        let wire = serde_json::to_value(query).expect("serialise");
        assert_eq!(
            wire,
            json!({
                "view": "chats",
                "filter": [
                    { "type": "any", "children": [1, 2] },
                    { "type": "text", "text": "Astrid" },
                    { "type": "messageText", "text": "Astrid" },
                ],
            })
        );
        assert!(search_query(" \n", ChatListView::Left).is_none());
    }

    #[test]
    fn the_text_is_cut_to_what_mdk_takes_between_characters() {
        assert_eq!(truncated("abc", 2), "ab");
        // A flag is two characters of four bytes each, and one character as the user sees it.
        let flags = "🇩🇰🇩🇰";
        assert_eq!(truncated(flags, 12), "🇩🇰");
        assert_eq!(truncated("é", 1), "");
        let long = "x".repeat(600);
        let query = search_query(&long, ChatListView::Chats).expect("a search");
        let wire = serde_json::to_value(query).expect("serialise");
        assert_eq!(
            wire["filter"][1]["text"].as_str().map(str::len),
            Some(MAX_SEARCH_BYTES)
        );
    }

    #[test]
    fn what_was_found_is_shown_up_to_what_mdk_takes_and_said_to_be_more() {
        let ids = |count: usize, tag: &str| {
            (0..count)
                .map(|at| format!("{tag}{at}"))
                .collect::<Vec<_>>()
        };
        let few = ChatSearchFound::of(ids(2, "c"), Vec::new());
        assert!(few.left.is_none() && !few.truncated);
        let wire = serde_json::to_value(few.chats).expect("serialise");
        assert_eq!(
            wire,
            json!({ "view": "chats", "filter": [{ "type": "groupIds", "groupIds": ["c0", "c1"] }] })
        );
        let many = ChatSearchFound::of(ids(499, "c"), ids(2, "l"));
        assert!(many.truncated);
        let many = ChatSearchFound::of(ids(600, "c"), Vec::new());
        let wire = serde_json::to_value(many.chats).expect("serialise");
        let shown = wire["filter"][0]["groupIds"].as_array().map(Vec::len);
        assert_eq!(shown, Some(MAX_SHOWN_MATCHES));
    }
}
