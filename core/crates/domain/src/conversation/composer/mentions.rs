// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerMentionSupport.swift
//! The text field shows "@Ana"; what is stored and sent says "@npub1…". Only a person who was picked, or a name that one
//! member has, becomes a mention. Places in the text are counted in characters; none leaves the core.

use std::collections::BTreeSet;

use nostr::prelude::{FromBech32, PublicKey};
use serde::Serialize;
use specta::Type;

use crate::ipc::redact;

pub const NPUB_LENGTH: usize = 63;

/// Somebody in the chat who can be mentioned, as the account calls them.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MentionMember {
    pub account_id_hex: String,
    pub npub: String,
    pub display_name: String,
}
redact!(MentionMember);

/// A person who was picked, and where the "@" of their name is in the text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mention {
    pub start: usize,
    pub display_name: String,
    pub npub: String,
}

impl Mention {
    fn end(&self) -> usize {
        self.start + self.display_name.chars().count() + 1
    }

    fn is_in(&self, text: &[char]) -> bool {
        let token: Vec<char> = format!("@{}", self.display_name).chars().collect();
        text.get(self.start..self.end()) == Some(token.as_slice())
    }
}

/// What the text field holds.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MentionText {
    pub text: String,
    pub mentions: Vec<Mention>,
}

fn is_word(character: Option<&char>) -> bool {
    character.is_some_and(|character| character.is_alphanumeric() || matches!(character, '_' | '/'))
}

fn boundary_before(text: &[char], at: usize) -> bool {
    at == 0 || !is_word(text.get(at - 1))
}

fn boundary_at(text: &[char], at: usize) -> bool {
    !is_word(text.get(at))
}

/// Whether it is a public key as NIP-19 writes it.
pub fn is_npub(text: &str) -> bool {
    text.len() == NPUB_LENGTH && text.starts_with("npub1") && PublicKey::from_bech32(text).is_ok()
}

/// The key in "@npub1…" at `at`.
fn npub_at(text: &[char], at: usize) -> Option<String> {
    let end = at + 1 + NPUB_LENGTH;
    let npub: String = text.get(at + 1..end)?.iter().collect();
    (boundary_at(text, end) && is_npub(&npub)).then_some(npub)
}

/// What is being typed after an "@" at the end of the text, which somebody can be picked for: where the "@" is, and what
/// follows it.
pub fn active_query(text: &str) -> Option<(usize, String)> {
    let chars: Vec<char> = text.chars().collect();
    let at = chars.iter().rposition(|character| *character == '@')?;
    if at > 0 && !chars[at - 1].is_whitespace() {
        return None;
    }
    let query: String = chars[at + 1..].iter().collect();
    if query.chars().any(char::is_whitespace) {
        return None;
    }
    // A whole key needs nobody picked.
    (!(query.starts_with("npub1") && query.chars().count() >= NPUB_LENGTH)).then_some((at, query))
}

/// The text with `member` picked for what was typed after the "@".
pub fn picked(current: &MentionText, member: &MentionMember) -> MentionText {
    let Some((at, _)) = active_query(&current.text) else {
        return current.clone();
    };
    let before: String = current.text.chars().take(at).collect();
    let text = format!("{before}@{} ", member.display_name);
    let end = at + member.display_name.chars().count() + 1;
    let mut mentions: Vec<Mention> = reconciled(&current.mentions, &current.text, &text)
        .into_iter()
        .filter(|mention| mention.end() <= at || mention.start >= end)
        .collect();
    mentions.push(Mention {
        start: at,
        display_name: member.display_name.clone(),
        npub: member.npub.clone(),
    });
    MentionText { text, mentions }
}

/// Where the picked people are after the text changed. An edit that touches a name takes its person away, and so does one
/// that could have added or removed any of several same names.
pub fn reconciled(mentions: &[Mention], before: &str, after: &str) -> Vec<Mention> {
    let (old, new): (Vec<char>, Vec<char>) = (before.chars().collect(), after.chars().collect());
    if old == new {
        return mentions
            .iter()
            .filter(|mention| mention.is_in(&new))
            .cloned()
            .collect();
    }
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let most = old.len().min(new.len()) - prefix;
    let suffix = old
        .iter()
        .rev()
        .zip(new.iter().rev())
        .take(most)
        .take_while(|(a, b)| a == b)
        .count();
    let change_end = old.len() - suffix;
    mentions
        .iter()
        .filter_map(|mention| {
            let token = format!("@{}", mention.display_name);
            let (were, are) = (
                before.matches(&token).count(),
                after.matches(&token).count(),
            );
            if were != are && were.max(are) > 1 {
                return None;
            }
            if mention.end() > prefix && mention.start < change_end {
                return None;
            }
            let mut moved = mention.clone();
            if mention.end() > prefix {
                moved.start = (mention.start + new.len()).checked_sub(old.len())?;
            }
            moved.is_in(&new).then_some(moved)
        })
        .collect()
}

/// Stored text as the field shows it. A key nobody knows the name of stays a key.
pub fn displayed(canonical: &str, name_of: impl Fn(&str) -> Option<String>) -> MentionText {
    let chars: Vec<char> = canonical.chars().collect();
    let mut shown = MentionText::default();
    let mut length = 0;
    let mut index = 0;
    while index < chars.len() {
        let npub = (chars[index] == '@' && boundary_before(&chars, index))
            .then(|| npub_at(&chars, index))
            .flatten();
        if let Some((npub, name)) = npub.and_then(|npub| name_of(&npub).map(|name| (npub, name))) {
            shown.mentions.push(Mention {
                start: length,
                display_name: name.clone(),
                npub,
            });
            shown.text.push('@');
            shown.text.push_str(&name);
            length += name.chars().count() + 1;
            index += NPUB_LENGTH + 1;
        } else {
            shown.text.push(chars[index]);
            length += 1;
            index += 1;
        }
    }
    shown
}

/// The text as it is stored and sent. `members` is none while they are not known: then only who was picked is a mention.
/// A picked person who is not a member any more is none.
pub fn canonical(shown: &MentionText, members: Option<&[MentionMember]>) -> String {
    let text: Vec<char> = shown.text.chars().collect();
    let mut candidates: Vec<(Vec<char>, &str)> = members
        .unwrap_or_default()
        .iter()
        .filter(|member| !member.npub.is_empty() && !member.display_name.trim().is_empty())
        .map(|member| (member.display_name.chars().collect(), member.npub.as_str()))
        .collect();
    candidates.sort_by_key(|(name, _)| std::cmp::Reverse(name.len()));
    let mention_at = |at: usize| -> Option<(String, usize)> {
        if let Some(npub) = npub_at(&text, at) {
            return Some((npub, at + 1 + NPUB_LENGTH));
        }
        let selected = shown.mentions.iter().find(|mention| mention.start == at);
        if let Some(selected) =
            selected.filter(|mention| mention.is_in(&text) && boundary_at(&text, mention.end()))
        {
            let valid = members.map_or_else(
                || is_npub(&selected.npub),
                |members| members.iter().any(|member| member.npub == selected.npub),
            );
            return valid.then(|| (selected.npub.clone(), selected.end()));
        }
        for (name, _) in &candidates {
            let end = at + 1 + name.len();
            if text.get(at + 1..end) != Some(name.as_slice()) || !boundary_at(&text, end) {
                continue;
            }
            let keys: BTreeSet<&str> = candidates
                .iter()
                .filter(|(other, _)| other == name)
                .map(|(_, npub)| *npub)
                .collect();
            let mut keys = keys.into_iter();
            return match (keys.next(), keys.next()) {
                (Some(key), None) => Some((key.to_owned(), end)),
                _ => None,
            };
        }
        None
    };
    let mut result = String::with_capacity(shown.text.len());
    let mut index = 0;
    while index < text.len() {
        let found = (text[index] == '@' && boundary_before(&text, index))
            .then(|| mention_at(index))
            .flatten();
        if let Some((npub, end)) = found {
            result.push('@');
            result.push_str(&npub);
            index = end;
        } else {
            result.push(text[index]);
            index += 1;
        }
    }
    result
}

/// Trimmed, with the picked people where they are then. Trimming may not move them.
pub fn trimmed(shown: &MentionText) -> MentionText {
    let leading = shown.text.chars().count() - shown.text.trim_start().chars().count();
    let text = shown.text.trim().to_owned();
    let chars: Vec<char> = text.chars().collect();
    let mentions = shown
        .mentions
        .iter()
        .filter_map(|mention| {
            let moved = Mention {
                start: mention.start.checked_sub(leading)?,
                ..mention.clone()
            };
            moved.is_in(&chars).then_some(moved)
        })
        .collect();
    MentionText { text, mentions }
}

#[cfg(test)]
#[path = "mentions_tests.rs"]
mod tests;
