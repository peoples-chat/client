// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchText.matches, GlobalMessageSearchEngine.search) and
// whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearch.swift (ConversationSearchCorpus), over MDK v0.19.0's
// timeline pages.
//! Searching messages where they are stored. The Mac reads MDK's pages in its own process; the web view would have to take
//! each page of 200 full records across IPC (61.8 MB for 50,000 messages), so the pages are read and matched here and only
//! what matched goes across. The commands are in api/search.rs. See docs/search.md.

use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use marmot_app::{TimelineMessageQuery, TimelineMessageRecord, TimelinePage, TimelinePagination};
use serde::Serialize;
use specta::Type;
use unicode_normalization::UnicodeNormalization;

use super::withheld::Withheld;
use crate::ipc::redact;

pub mod links;
pub mod text;
pub use links::{SharedLink, SharedLinks, shared_links};
pub use text::{Snippet, snippet, words};

/// Messages read at once.
pub const PAGE_LIMIT: usize = 200;
/// A search of all messages keeps this many of the newest matches.
pub const RESULT_LIMIT: usize = 50;
/// The kind of a chat message: the only rows a search looks at.
const CHAT_MESSAGE_KIND: u64 = 9;

/// A match of a search of all messages, as it was read. The command names its sender and its chat and cuts its snippet
/// (`api/search.rs`).
#[derive(Clone, PartialEq, Eq)]
pub struct MessageSearchHit {
    pub group_id_hex: String,
    pub message_id_hex: String,
    pub sender: String,
    pub timeline_at: u64,
    pub plaintext: String,
}
redact!(MessageSearchHit);

/// A match in one conversation.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSearchMatch {
    pub message_id_hex: String,
    /// So that the conversation can leave out people it hides.
    pub sender: String,
}
redact!(ConversationSearchMatch);

/// Composed and in lower case, as a query is folded (`text::words`).
pub fn fold(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

/// The words as given, folded again, without empty ones.
pub fn folded_words(words: &[String]) -> Vec<String> {
    words
        .iter()
        .map(|word| fold(word))
        .filter(|word| !word.is_empty())
        .collect()
}

/// Whether folded text has every word, in the order of the query.
pub fn matches(folded: &str, words: &[String]) -> bool {
    if words.is_empty() {
        return false;
    }
    let mut from = 0;
    for word in words {
        match folded[from..].find(word.as_str()) {
            Some(at) => from += at + word.len(),
            None => return false,
        }
    }
    true
}

/// Rows that still stand and that a person wrote, with text.
fn searchable(record: &TimelineMessageRecord) -> bool {
    record.kind == CHAT_MESSAGE_KIND
        && !record.deleted
        && record.invalidation_status.is_none()
        && !record.message_id_hex.is_empty()
        && !record.plaintext.trim().is_empty()
}

/// A message the account sees that has the words. What it does not see (`conversation/withheld.rs`) is never found.
fn found(record: &TimelineMessageRecord, words: &[String], withheld: &Withheld) -> bool {
    searchable(record)
        && !withheld.hides(&record.group_id_hex, &record.message_id_hex, &record.sender)
        && matches(&fold(&record.plaintext), words)
}

/// What MDK's own filter may narrow the pages to: the longest word, when it is ASCII letters and digits only.
///
/// MDK keeps a row whose lower-cased text has the needle (`marmot_search_contains`). A run of ASCII letters and digits in
/// the composed text is the same run in the text before composing, since composing never makes or moves such a character,
/// so every row that matches here passes MDK's filter: the filter is only faster, never different. Other words are
/// not handed to it, as MDK does not compose the text first.
pub fn needle(words: &[String]) -> Option<String> {
    words
        .iter()
        .filter(|word| word.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .max_by_key(|word| word.len())
        .cloned()
}

fn page_query(
    group_id_hex: &str,
    needle: Option<&str>,
    before: Option<(u64, String)>,
) -> TimelineMessageQuery {
    let (before, before_message_id) = before.map_or((None, None), |(at, id)| (Some(at), Some(id)));
    TimelineMessageQuery {
        group_id_hex: Some(group_id_hex.to_owned()),
        search: needle.map(str::to_owned),
        pagination: TimelinePagination {
            before,
            before_message_id,
            limit: Some(PAGE_LIMIT),
            ..TimelinePagination::default()
        },
        ..TimelineMessageQuery::default()
    }
}

/// A newer search of the same kind was asked for: this one stops between pages.
#[derive(Debug, PartialEq, Eq)]
pub struct Superseded;

/// The searches of one kind: a new one makes the one before stop, as the Mac cancels its search task. A copy counts
/// the same searches.
#[derive(Clone, Default)]
pub struct Searches(Arc<AtomicU64>);

impl Searches {
    /// A new search: the ones before it stop at their next page.
    pub fn begin(&self) -> SearchTurn {
        SearchTurn {
            searches: self.clone(),
            turn: self.0.fetch_add(1, Ordering::SeqCst) + 1,
        }
    }
}

/// One app's searches. One of all messages at a time: a new one stops the one before at its next page. The same for the
/// search of a conversation and for the scan of a chat's links.
#[derive(Clone, Default)]
pub struct AppSearches {
    pub all_messages: Searches,
    pub conversation: Searches,
    /// The scan of a chat's links for its shared media library.
    pub links: Searches,
}

pub struct SearchTurn {
    searches: Searches,
    turn: u64,
}

impl SearchTurn {
    fn check(&self) -> Result<(), Superseded> {
        if self.searches.0.load(Ordering::SeqCst) == self.turn {
            Ok(())
        } else {
            Err(Superseded)
        }
    }
}

/// Why a search stopped.
#[derive(Debug)]
pub enum SearchError<E> {
    Read(E),
    Superseded,
}

impl<E> From<Superseded> for SearchError<E> {
    fn from(_: Superseded) -> Self {
        Self::Superseded
    }
}

fn is_newer(a: &MessageSearchHit, b: &MessageSearchHit) -> bool {
    if a.timeline_at != b.timeline_at {
        a.timeline_at > b.timeline_at
    } else {
        a.message_id_hex > b.message_id_hex
    }
}

fn hit(record: &TimelineMessageRecord) -> MessageSearchHit {
    MessageSearchHit {
        group_id_hex: record.group_id_hex.clone(),
        message_id_hex: record.message_id_hex.clone(),
        sender: record.sender.clone(),
        timeline_at: record.timeline_at,
        plaintext: record.plaintext.clone(),
    }
}

fn retain_newest(found: MessageSearchHit, hits: &mut Vec<MessageSearchHit>) {
    let same = |one: &MessageSearchHit| {
        one.group_id_hex == found.group_id_hex && one.message_id_hex == found.message_id_hex
    };
    if hits.iter().any(same) {
        return;
    }
    hits.push(found);
    hits.sort_by(|a, b| {
        if is_newer(a, b) {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    hits.truncate(RESULT_LIMIT);
}

/// The pages of a chat's history, newest first, each oldest first inside, until `visit` says stop or the cursor does
/// not move.
fn each_page<E>(
    read: &mut impl FnMut(TimelineMessageQuery) -> Result<TimelinePage, E>,
    turn: &SearchTurn,
    group_id_hex: &str,
    needle: Option<&str>,
    mut visit: impl FnMut(&TimelinePage) -> bool,
) -> Result<(), SearchError<E>> {
    let mut before: Option<(u64, String)> = None;
    loop {
        turn.check()?;
        let page =
            read(page_query(group_id_hex, needle, before.clone())).map_err(SearchError::Read)?;
        if !visit(&page) || !page.has_more_before {
            return Ok(());
        }
        let Some(oldest) = page.messages.first() else {
            return Ok(());
        };
        let next = (oldest.timeline_at, oldest.message_id_hex.clone());
        if before.as_ref() == Some(&next) {
            return Ok(());
        }
        before = Some(next);
    }
}

/// The newest 50 matches in the chats named, newest first. Each chat is read from its newest message back, until a page
/// is older than the oldest of 50 that were found.
pub fn search_messages<E>(
    mut read: impl FnMut(TimelineMessageQuery) -> Result<TimelinePage, E>,
    turn: &SearchTurn,
    group_ids_hex: &[String],
    words: &[String],
    withheld: &Withheld,
) -> Result<Vec<MessageSearchHit>, SearchError<E>> {
    let words = folded_words(words);
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let needle = needle(&words);
    let mut hits: Vec<MessageSearchHit> = Vec::with_capacity(RESULT_LIMIT + 1);
    let mut seen = HashSet::new();
    for group in group_ids_hex {
        if !seen.insert(group) {
            continue;
        }
        each_page(&mut read, turn, group, needle.as_deref(), |page| {
            for record in page.messages.iter().rev() {
                if found(record, &words, withheld) {
                    retain_newest(hit(record), &mut hits);
                }
            }
            let (Some(oldest), Some(cutoff)) = (page.messages.first(), hits.last()) else {
                return true;
            };
            !(hits.len() == RESULT_LIMIT && !is_newer(&hit(oldest), cutoff))
        })?;
    }
    Ok(hits)
}

/// Every match in one chat, oldest first.
pub fn conversation_matches<E>(
    mut read: impl FnMut(TimelineMessageQuery) -> Result<TimelinePage, E>,
    turn: &SearchTurn,
    group_id_hex: &str,
    words: &[String],
    withheld: &Withheld,
) -> Result<Vec<ConversationSearchMatch>, SearchError<E>> {
    let words = folded_words(words);
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let mut pages_newest_first: Vec<Vec<ConversationSearchMatch>> = Vec::new();
    each_page(
        &mut read,
        turn,
        group_id_hex,
        needle(&words).as_deref(),
        |page| {
            let matched = page
                .messages
                .iter()
                .filter(|record| found(record, &words, withheld));
            let matched = matched.map(|record| ConversationSearchMatch {
                message_id_hex: record.message_id_hex.clone(),
                sender: record.sender.clone(),
            });
            pages_newest_first.push(matched.collect());
            true
        },
    )?;
    Ok(pages_newest_first.into_iter().rev().flatten().collect())
}

#[cfg(test)]
mod tests;
