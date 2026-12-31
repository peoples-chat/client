// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageReactionsModel.swift (MessageReactionsModel,
// ReactionDetailsPresentation) and ConversationViewModel.swift (ReactionDetails)
//! Everybody who reacted to a message, by emoji, as the reactions sheet shows them. MDK has them all
//! (`message_reactions`); the window's row names some only. The account's own reactions are those on their way too
//! (`pending.rs`). It is read again when MDK says the chat changed, when what is on its way changes, and when the
//! runtime runs again.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Weak},
};

use marmot_app::{self as app, MarmotAppEvent};
use serde::Serialize;
use specta::Type;
use tokio::sync::{broadcast, watch};

use super::pending::{PendingActions, own_emojis_of};
use crate::{
    api::messages::local,
    door::WeakCore,
    ipc::redact,
    runtime::RuntimePhase,
    scope::AccountScope,
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// Those who reacted with one emoji: the others in MDK's order, then the account.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmojiGroup {
    pub emoji: String,
    pub senders: Vec<String>,
    pub count: u32,
}
redact!(EmojiGroup);

/// What the sheet shows.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ReactionDetails {
    /// Not read yet.
    Loading,
    /// The first read failed, or every read since there were none.
    Failed { error: OpenError },
    /// Nobody reacted.
    Empty,
    /// By how many reacted, most first, then by emoji. `refreshFailed`: the last read failed, and this is the one before.
    #[serde(rename_all = "camelCase")]
    Details {
        groups: Vec<EmojiGroup>,
        refresh_failed: bool,
    },
}
redact!(ReactionDetails);

/// Everybody's reactions by emoji. `own` reacted with `mine`, whatever MDK's read says of them.
pub fn emoji_groups(
    read: &[app::TimelineUserReaction],
    own: &str,
    mine: &BTreeSet<String>,
) -> Vec<EmojiGroup> {
    let mut others: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for reaction in read {
        if reaction.emoji.is_empty()
            || reaction.sender.is_empty()
            || reaction.sender.eq_ignore_ascii_case(own)
        {
            continue;
        }
        let senders = others.entry(reaction.emoji.as_str()).or_default();
        if !senders.contains(&reaction.sender) {
            senders.push(reaction.sender.clone());
        }
    }
    let emojis: BTreeSet<&str> = others
        .keys()
        .copied()
        .chain(mine.iter().map(String::as_str))
        .collect();
    let mut groups: Vec<EmojiGroup> = emojis
        .into_iter()
        .filter(|emoji| !emoji.is_empty())
        .map(|emoji| {
            let mut senders = others.get(emoji).cloned().unwrap_or_default();
            if mine.contains(emoji) && !own.is_empty() {
                senders.push(own.to_owned());
            }
            EmojiGroup {
                emoji: emoji.to_owned(),
                count: u32::try_from(senders.len()).unwrap_or(u32::MAX),
                senders,
            }
        })
        .collect();
    groups.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.emoji.cmp(&b.emoji)));
    groups
}

/// What the sheet shows after a read: a failed one keeps the groups there were.
pub fn after_read(
    before: &ReactionDetails,
    read: Result<Vec<EmojiGroup>, OpenError>,
) -> ReactionDetails {
    match read {
        Ok(groups) if groups.is_empty() => ReactionDetails::Empty,
        Ok(groups) => ReactionDetails::Details {
            groups,
            refresh_failed: false,
        },
        Err(error) => match before {
            ReactionDetails::Details { groups, .. } => ReactionDetails::Details {
                groups: groups.clone(),
                refresh_failed: true,
            },
            _ => ReactionDetails::Failed { error },
        },
    }
}

/// Whether `event` says that something of the chat changed for `account`.
fn touches(event: &MarmotAppEvent, account: &str, chat: &str) -> bool {
    match event {
        MarmotAppEvent::MessageReceived(received) => {
            received.account_id_hex.eq_ignore_ascii_case(account)
                && hex::encode(received.message.group_id.as_slice()) == chat
        }
        MarmotAppEvent::ProjectionUpdated(projected) => {
            projected.account_id_hex.eq_ignore_ascii_case(account)
                && projected.update.group_id_hex.eq_ignore_ascii_case(chat)
        }
        _ => false,
    }
}

/// What a sheet follows: the latest details.
pub struct DetailsChanges(pub watch::Receiver<ReactionDetails>);

impl SubscriptionSource for DetailsChanges {
    type Item = ReactionDetails;
    // Only the latest counts.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<ReactionDetails> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

/// Reads who reacted to `id` in `chat` (lowercase hex) for `scope`, and again whenever it may have changed, until nobody
/// follows `details` or the scope is gone.
pub(crate) async fn keep(
    core: WeakCore,
    scope: Weak<AccountScope>,
    chat: String,
    id: String,
    details: watch::Sender<ReactionDetails>,
) {
    let Some((mut states, mut pending_changes, pending)) = core.get().and_then(|core| {
        let scope = scope.upgrade()?;
        let outbox = scope.outbox();
        Some((
            core.runtime().subscribe(),
            outbox.follow(),
            outbox.pending(),
        ))
    }) else {
        return;
    };
    loop {
        // What may change it is followed before it is read.
        let mut events = core
            .get()
            .and_then(|core| core.runtime().lease().ok())
            .map(|lease| lease.runtime.subscribe_events());
        let Some(read) = read(&core, &scope, &chat, &id, &pending).await else {
            return;
        };
        details.send_if_modified(|shown| {
            let next = after_read(shown, read);
            let changed = *shown != next;
            *shown = next;
            changed
        });
        let Some(owner) = scope
            .upgrade()
            .map(|scope| scope.account().account_id_hex.clone())
        else {
            return;
        };
        let running = states.borrow_and_update().phase == RuntimePhase::Running;
        tokio::select! {
            () = details.closed() => return,
            () = async {
                match events.as_mut() {
                    Some(events) => loop {
                        match events.recv().await {
                            Some(event) if touches(&event, &owner, &chat) => return,
                            Some(_) => {}
                            // The runtime stopped: it is read again when it runs.
                            None => std::future::pending::<()>().await,
                        }
                    },
                    None => std::future::pending().await,
                }
            } => {}
            () = async {
                loop {
                    match pending_changes.recv().await {
                        Ok(changed) if changed == chat => return,
                        Ok(_) => {}
                        Err(broadcast::error::RecvError::Lagged(_)) => return,
                        Err(broadcast::error::RecvError::Closed) => std::future::pending::<()>().await,
                    }
                }
            } => {}
            () = async {
                let mut was = running;
                while states.changed().await.is_ok() {
                    let now = states.borrow_and_update().phase == RuntimePhase::Running;
                    if now && !was {
                        return;
                    }
                    was = now;
                }
                std::future::pending::<()>().await;
            } => {}
        }
    }
}

/// One read, with the account's reactions on their way. None once the core or the scope is gone.
async fn read(
    core: &WeakCore,
    scope: &Weak<AccountScope>,
    chat: &str,
    id: &str,
    pending: &Arc<PendingActions>,
) -> Option<Result<Vec<EmojiGroup>, OpenError>> {
    let (core, scope) = (core.get()?, scope.upgrade()?);
    let owner = scope.account().account_id_hex.clone();
    let (group, message) = (chat.to_owned(), id.to_owned());
    let read = local(core.runtime(), &scope, move |open, account| {
        open.runtime.message_reactions(account, &group, &message)
    })
    .await;
    Some(read.map(|read| {
        let mine = pending.own_reactions(id, own_emojis_of(&read, &owner));
        emoji_groups(&read, &owner, &mine)
    }))
}

#[cfg(test)]
#[path = "reactors_tests.rs"]
mod tests;
