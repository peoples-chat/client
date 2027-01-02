// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (editMessage,
// deleteMessageForEveryone, performReaction: what shows before MDK answers, and is taken back when it refuses) and
// whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationViewModel.swift (votePoll, discardFailedPollVote,
// clearProjectedPollSelections)
//! What the account did to messages and MDK's rows do not show yet: an edit, a deletion for everyone, reactions added or
//! taken back, a vote in a poll. The windows lay it over MDK's rows, as they lay a retry over them, until the rows show it;
//! a refusal takes back only what it changed.

use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
};

use marmot_app as app;
use marmot_app::conversation_presentation as presentation;
use tokio::sync::broadcast;

use crate::conversation::polls::choice::same;

/// An edit on its way.
#[derive(Clone, Debug, PartialEq, Eq)]
struct PendingEdit {
    text: String,
    /// The latest edit MDK's row had when a window first showed it: a newer one there ends it. None until then.
    after: Option<Option<String>>,
}

/// Reactions on their way to one message.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ReactionChange {
    pub added: BTreeSet<String>,
    pub removed: BTreeSet<String>,
    /// All of the account's reactions are taken back: which they are, the next window that shows the message says.
    remove_all: bool,
}

impl ReactionChange {
    fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty() && !self.remove_all
    }
}

/// A reaction asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReactionOperation {
    Add(String),
    /// Taking back takes all of the account's reactions to the message.
    RemoveAll,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Pending {
    chat: String,
    deleting: bool,
    edit: Option<PendingEdit>,
    reactions: ReactionChange,
    /// The reactions asked for and not answered.
    running: Vec<ReactionOperation>,
    /// The votes in a poll that were not refused and MDK's row does not show, the oldest first: the newest is shown.
    votes: Vec<(u64, Vec<String>)>,
}

impl Pending {
    fn is_empty(&self) -> bool {
        !self.deleting
            && self.edit.is_none()
            && self.reactions.is_empty()
            && self.running.is_empty()
            && self.votes.is_empty()
    }
}

/// What a reaction changed, to take back when it is refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReactionBegun {
    operation: ReactionOperation,
    before: ReactionChange,
}

/// The account's actions on their way, by message.
pub struct PendingActions {
    by_message: Mutex<HashMap<String, Pending>>,
    changes: broadcast::Sender<String>,
    /// The last vote's number.
    votes: AtomicU64,
}

impl Default for PendingActions {
    fn default() -> Self {
        Self::new(broadcast::Sender::new(1))
    }
}

impl PendingActions {
    /// Tells the windows through `changes`, by the chat's id in lowercase hex.
    pub fn new(changes: broadcast::Sender<String>) -> Self {
        Self {
            by_message: Mutex::default(),
            changes,
            votes: AtomicU64::new(0),
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Pending>> {
        self.by_message
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, chat: &str, id: &str, work: impl FnOnce(&mut Pending)) {
        {
            let mut all = self.lock();
            let pending = all
                .entry(id.to_ascii_lowercase())
                .or_insert_with(|| Pending {
                    chat: chat.to_ascii_lowercase(),
                    ..Pending::default()
                });
            work(pending);
            if pending.is_empty() {
                all.remove(&id.to_ascii_lowercase());
            }
        }
        // No window is open: nobody to tell.
        let _ = self.changes.send(chat.to_ascii_lowercase());
    }

    pub fn deleting(&self, chat: &str, id: &str, deleting: bool) {
        self.change(chat, id, |pending| pending.deleting = deleting);
    }

    pub fn is_deleting(&self, id: &str) -> bool {
        self.lock()
            .get(&id.to_ascii_lowercase())
            .is_some_and(|pending| pending.deleting)
    }

    /// The message shows `text` until its row does, or a newer edit.
    pub fn edit(&self, chat: &str, id: &str, text: String) {
        self.change(chat, id, |pending| {
            pending.edit = Some(PendingEdit { text, after: None });
        });
    }

    /// Takes back an edit that was refused, unless a later one is on its way.
    pub fn edit_refused(&self, chat: &str, id: &str, text: &str) {
        self.change(chat, id, |pending| {
            if pending.edit.as_ref().is_some_and(|edit| edit.text == text) {
                pending.edit = None;
            }
        });
    }

    /// Begins a reaction. None when it would overlap one on its way: two additions of one emoji, or anything with a taking
    /// back.
    pub fn begin_reaction(
        &self,
        chat: &str,
        id: &str,
        operation: ReactionOperation,
    ) -> Option<ReactionBegun> {
        let running = self
            .lock()
            .get(&id.to_ascii_lowercase())
            .map(|pending| pending.running.clone())
            .unwrap_or_default();
        let overlaps = running.contains(&ReactionOperation::RemoveAll)
            || (operation == ReactionOperation::RemoveAll && !running.is_empty())
            || running.contains(&operation);
        if overlaps {
            return None;
        }
        let mut begun = None;
        self.change(chat, id, |pending| {
            let before = pending.reactions.clone();
            match &operation {
                ReactionOperation::Add(emoji) => {
                    pending.reactions.added.insert(emoji.clone());
                    pending.reactions.removed.remove(emoji);
                }
                ReactionOperation::RemoveAll => {
                    pending.reactions.added.clear();
                    pending.reactions.remove_all = true;
                }
            }
            pending.running.push(operation.clone());
            begun = Some(ReactionBegun { operation, before });
        });
        begun
    }

    /// Ends a reaction. Refused, only what it changed is taken back: others may have come since. A taking back overlaps
    /// nothing, so all is as before it.
    pub fn end_reaction(&self, chat: &str, id: &str, begun: &ReactionBegun, refused: bool) {
        self.change(chat, id, |pending| {
            if let Some(at) = pending
                .running
                .iter()
                .position(|one| *one == begun.operation)
            {
                pending.running.remove(at);
            }
            if !refused {
                return;
            }
            match &begun.operation {
                ReactionOperation::Add(emoji) => {
                    restore(&mut pending.reactions.added, &begun.before.added, emoji);
                    restore(&mut pending.reactions.removed, &begun.before.removed, emoji);
                }
                ReactionOperation::RemoveAll => pending.reactions = begun.before.clone(),
            }
        });
    }

    /// A vote in the poll `id` is on its way: it is shown until MDK's row shows it. Answers its number.
    pub fn begin_vote(&self, chat: &str, id: &str, selection: Vec<String>) -> u64 {
        let number = self.votes.fetch_add(1, Ordering::Relaxed) + 1;
        self.change(chat, id, |pending| pending.votes.push((number, selection)));
        number
    }

    /// Ends a vote. Refused, the newest of the others is shown, or MDK's row. Taken, the older ones are over.
    pub fn end_vote(&self, chat: &str, id: &str, number: u64, refused: bool) {
        self.change(chat, id, |pending| {
            if refused {
                pending.votes.retain(|(one, _)| *one != number);
            } else {
                pending.votes.retain(|(one, _)| *one >= number);
            }
        });
    }

    /// The account's vote in a poll on its way, as it is shown: the newest.
    pub fn vote_of(&self, id: &str) -> Option<Vec<String>> {
        let all = self.lock();
        let (_, newest) = all.get(&id.to_ascii_lowercase())?.votes.last()?;
        Some(newest.clone())
    }

    /// The account's reactions to a message with those on their way: `own` is what MDK says it has.
    pub fn own_reactions(&self, id: &str, mut own: BTreeSet<String>) -> BTreeSet<String> {
        let all = self.lock();
        let Some(change) = all
            .get(&id.to_ascii_lowercase())
            .map(|pending| &pending.reactions)
        else {
            return own;
        };
        if change.remove_all {
            own.clear();
        }
        own.retain(|emoji| !change.removed.contains(emoji));
        own.extend(change.added.iter().cloned());
        own
    }

    /// Taking back found nothing to take on this device: what MDK says the account has is what is not taken back.
    pub fn reconciled(&self, chat: &str, id: &str, own: &BTreeSet<String>) {
        self.change(chat, id, |pending| {
            pending.reactions.remove_all = false;
            pending
                .reactions
                .removed
                .retain(|emoji| !own.contains(emoji));
        });
    }

    /// MDK's row and its references as they show with what is on its way. What the row shows by now is no longer kept:
    /// kept, it would change a later one.
    pub fn applied(
        &self,
        row: &app::TimelineMessageRecord,
        references: &mut presentation::ConversationMessageReferences,
        own: &str,
    ) -> Option<app::TimelineMessageRecord> {
        let id = row.message_id_hex.to_ascii_lowercase();
        let mut all = self.lock();
        let pending = all.get_mut(&id)?;
        if pending.deleting && row.deleted {
            pending.deleting = false;
        }
        // The row shows the newest vote: it and those before it are over.
        let shows_vote = pending.votes.last().is_some_and(|(_, newest)| {
            row.poll
                .as_ref()
                .is_some_and(|poll| same(&poll.local_selection, newest))
        });
        if shows_vote {
            pending.votes.clear();
        }
        let latest = row
            .edit
            .as_ref()
            .map(|edit| edit.latest_edit_message_id_hex.clone());
        if let Some(edit) = pending.edit.as_mut() {
            let after = edit.after.get_or_insert_with(|| latest.clone());
            if *after != latest || edit.text == row.plaintext {
                pending.edit = None;
            }
        }
        let mine: BTreeSet<String> = own_emojis(&references.reactions).into_iter().collect();
        if std::mem::take(&mut pending.reactions.remove_all) {
            pending.reactions.removed.extend(mine.iter().cloned());
        }
        pending
            .reactions
            .added
            .retain(|emoji| !mine.contains(emoji));
        pending
            .reactions
            .removed
            .retain(|emoji| mine.contains(emoji));
        let shown = pending.clone();
        if pending.is_empty() {
            all.remove(&id);
        }
        drop(all);
        if !shown.reactions.is_empty() {
            references.reactions = with_change(&references.reactions, &shown.reactions, own);
        }
        if !shown.deleting && shown.edit.is_none() {
            return None;
        }
        let mut changed = row.clone();
        if let Some(edit) = shown.edit {
            changed.plaintext = edit.text;
            // It says "Edited", and has no history yet.
            changed
                .edit
                .get_or_insert_with(|| app::TimelineEditSummary {
                    edit_count: 0,
                    latest_edit_message_id_hex: String::new(),
                    edited_at: 0,
                });
        }
        if shown.deleting && !row.deleted {
            changed.deleted = true;
            // Who deleted it is for MDK to say.
            changed.deletion_source = app::DeletionSource::Unknown;
        }
        Some(changed)
    }
}

fn restore(set: &mut BTreeSet<String>, before: &BTreeSet<String>, emoji: &str) {
    if before.contains(emoji) {
        set.insert(emoji.to_owned());
    } else {
        set.remove(emoji);
    }
}

/// The emojis `owner` reacted with, of everybody's reactions to a message.
pub fn own_emojis_of(read: &[app::TimelineUserReaction], owner: &str) -> BTreeSet<String> {
    read.iter()
        .filter(|reaction| reaction.sender.eq_ignore_ascii_case(owner))
        .map(|reaction| reaction.emoji.clone())
        .collect()
}

pub fn own_emojis(reactions: &presentation::ConversationReactions) -> Vec<String> {
    reactions
        .items
        .iter()
        .filter(|item| item.viewer_reacted)
        .map(|item| item.emoji.clone())
        .collect()
}

/// The reactions with what is on its way: `own` is the account, as it is among those who reacted.
pub fn with_change(
    reactions: &presentation::ConversationReactions,
    change: &ReactionChange,
    own: &str,
) -> presentation::ConversationReactions {
    let mut items: Vec<presentation::ConversationReaction> = reactions
        .items
        .iter()
        .filter_map(|item| {
            if change.removed.contains(&item.emoji) && item.viewer_reacted {
                let count = item.count.saturating_sub(1);
                (count > 0).then(|| presentation::ConversationReaction {
                    count,
                    viewer_reacted: false,
                    reactors: item
                        .reactors
                        .iter()
                        .filter(|id| *id != own)
                        .cloned()
                        .collect(),
                    ..item.clone()
                })
            } else if change.added.contains(&item.emoji) && !item.viewer_reacted {
                let mut reactors = item.reactors.clone();
                reactors.push(own.to_owned());
                Some(presentation::ConversationReaction {
                    count: item.count + 1,
                    viewer_reacted: true,
                    reactors,
                    ..item.clone()
                })
            } else {
                Some(item.clone())
            }
        })
        .collect();
    for emoji in &change.added {
        if !items.iter().any(|item| &item.emoji == emoji) {
            items.push(presentation::ConversationReaction {
                emoji: emoji.clone(),
                count: 1,
                reactors: vec![own.to_owned()],
                viewer_reacted: true,
                reaction_message_id_hex: None,
            });
        }
    }
    let sum = |all: &[presentation::ConversationReaction]| {
        all.iter().map(|item| item.count).sum::<usize>()
    };
    presentation::ConversationReactions {
        total_count: (reactions.total_count + sum(&items)).saturating_sub(sum(&reactions.items)),
        total_kinds: items.len() + reactions.omitted_kinds,
        items,
        omitted_kinds: reactions.omitted_kinds,
    }
}

#[cfg(test)]
#[path = "pending_tests.rs"]
mod tests;
