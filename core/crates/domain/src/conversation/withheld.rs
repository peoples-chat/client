// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (setBlockedAuthorIds,
// isBlockedAuthor, visibleTimelineItem, and the reply preview of a blocked author), ConversationViewModel.swift
// (applyBlockedAuthors) and Core/MessageHideStore.swift
//! What an account does not see of its chats: the messages it deleted for itself (`hidden.rs`), and everything the people
//! it blocked wrote, in a group as in a chat of two. The window, the search, the pages and the gallery leave them out, and
//! an answer to a blocked person keeps no quote of them. An unblock brings it all back: nothing is removed from MDK.
//!
//! MDK 0.24 leaves the people blocked out of its own rows already (its view `visible_message_timeline`), and sends a
//! window again when the list changes. The core holds the same rule because MDK's are not all the rows: a radio row is
//! the radio's (`radio/overlay.rs`), and MDK knows nothing of what was deleted for oneself.

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app::{AppError, MarmotAppRuntime, RuntimeBlockListSubscription};
use tokio::sync::broadcast::{self, error::RecvError};

use super::{hidden::HiddenMessages, outgoing::OutgoingChanges, polls::clock::PollClosing};
use crate::{
    chats::people::nicknames::{Nicknames, WindowNames},
    radio::overlay::Fed,
    subscriptions::{Received, Revision, SubscriptionSource},
};

/// What one account does not see, in the chats that were read.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Withheld {
    /// By chat, the messages it deleted for itself.
    hidden: BTreeMap<String, BTreeSet<String>>,
    /// The people it blocked, in lowercase.
    blocked: HashSet<String>,
}

impl Withheld {
    pub fn new(
        hidden: BTreeMap<String, BTreeSet<String>>,
        blocked: impl IntoIterator<Item = String>,
    ) -> Self {
        Self {
            hidden,
            blocked: blocked.into_iter().map(|key| key.to_lowercase()).collect(),
        }
    }

    /// What `owner` does not see: read from the file in `folder` and MDK's block list. A list that cannot be read is
    /// an error: a person known to be blocked must not show because the list cannot be read.
    pub fn read(
        native: &MarmotAppRuntime,
        account_ref: &str,
        folder: Option<&Path>,
        owner: &str,
    ) -> Result<Self, AppError> {
        let blocked = native.get_blocked_users(account_ref)?;
        let hidden = folder.map_or_else(BTreeMap::new, |folder| {
            HiddenMessages::in_folder(folder).of_account(owner)
        });
        Ok(Self::new(
            hidden,
            blocked.into_iter().map(|user| user.public_key),
        ))
    }

    /// Whether the account blocked `sender`.
    pub fn blocks(&self, sender: &str) -> bool {
        !self.blocked.is_empty() && self.blocked.contains(&sender.to_lowercase())
    }

    /// Whether the message `id` of `sender` in the chat `group` is not shown.
    pub fn hides(&self, group: &str, id: &str, sender: &str) -> bool {
        self.blocks(sender)
            || self
                .hidden
                .get(&group.to_lowercase())
                .is_some_and(|ids| ids.contains(&id.to_lowercase()))
    }
}

/// A message was hidden: the account (its id in hex) and the chat. The windows of that chat are sent again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HiddenChange {
    pub account_id_hex: String,
    pub group_id_hex: String,
}

/// Tells the open windows what was hidden.
#[derive(Clone)]
pub struct HiddenChanges(broadcast::Sender<HiddenChange>);

impl Default for HiddenChanges {
    fn default() -> Self {
        Self(broadcast::channel(16).0)
    }
}

impl HiddenChanges {
    pub fn tell(&self, change: HiddenChange) {
        // No window is open: nobody to tell.
        let _ = self.0.send(change);
    }

    pub fn follow(&self) -> broadcast::Receiver<HiddenChange> {
        self.0.subscribe()
    }
}

/// What one window does not show, as its source last read it. Its conversion reads it.
#[derive(Clone, Default)]
pub struct WindowWithheld(Arc<Mutex<Withheld>>);

impl WindowWithheld {
    pub fn new(first: Withheld) -> Self {
        Self(Arc::new(Mutex::new(first)))
    }

    pub fn get(&self) -> MutexGuard<'_, Withheld> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A window's source that also follows what its chat withholds, MDK's block list and the messages hidden in it, the
/// names the account gives others, when the next poll it shows closes, and the account's media messages on their way. A change of any gives [`Fed::Over`], so the
/// window is converted again from MDK's last state.
pub struct Withholding<S> {
    inner: S,
    blocks: Option<RuntimeBlockListSubscription>,
    hidden: Option<broadcast::Receiver<HiddenChange>>,
    names: Option<(broadcast::Receiver<String>, WindowNames)>,
    closing: Option<PollClosing>,
    outgoing: Option<OutgoingChanges>,
    owner: String,
    group: String,
    folder: Option<PathBuf>,
    shown: WindowWithheld,
}

impl<S> Withholding<S> {
    /// `owner` is the account's id in hex, `group` the chat's; the file of hidden messages is in `folder`.
    pub fn new(
        inner: S,
        blocks: RuntimeBlockListSubscription,
        hidden: broadcast::Receiver<HiddenChange>,
        (owner, group): (String, String),
        folder: Option<PathBuf>,
        shown: WindowWithheld,
    ) -> Self {
        Self {
            inner,
            blocks: Some(blocks),
            hidden: Some(hidden),
            names: None,
            closing: None,
            outgoing: None,
            owner,
            group,
            folder,
            shown,
        }
    }

    /// Follows the names the account gives (`changes`), into `names`.
    pub fn naming(mut self, changes: broadcast::Receiver<String>, names: WindowNames) -> Self {
        self.names = Some((changes, names));
        self
    }

    /// Follows when the polls of the window close.
    pub fn closing(mut self, polls: PollClosing) -> Self {
        self.closing = Some(polls);
        self
    }

    /// Follows the chat's media messages on their way, and their uploads.
    pub fn outgoing(mut self, changes: OutgoingChanges) -> Self {
        self.outgoing = Some(changes);
        self
    }

    fn read_names(&self) {
        if let Some((_, names)) = &self.names {
            *names.get() = self.folder.as_deref().map_or_else(BTreeMap::new, |folder| {
                Nicknames::in_folder(folder)
                    .snapshot()
                    .given_by(&self.owner)
            });
        }
    }

    fn read_hidden(&self) {
        let hidden = self.folder.as_deref().map_or_else(BTreeSet::new, |folder| {
            HiddenMessages::in_folder(folder).of(&self.owner, &self.group)
        });
        let mut shown = self.shown.get();
        shown.hidden = BTreeMap::from([(self.group.clone(), hidden)]);
    }
}

enum Change {
    Blocks(Option<marmot_app::BlockListSnapshot>),
    Hidden(Result<HiddenChange, RecvError>),
    Names(Result<String, RecvError>),
    PollClosed,
    Outgoing,
}

async fn next_list(blocks: &mut Option<RuntimeBlockListSubscription>) -> Change {
    match blocks {
        Some(blocks) => Change::Blocks(blocks.recv().await),
        None => std::future::pending().await,
    }
}

async fn next_names(names: &mut Option<(broadcast::Receiver<String>, WindowNames)>) -> Change {
    match names {
        Some((changes, _)) => Change::Names(changes.recv().await),
        None => std::future::pending().await,
    }
}

async fn next_closed(closing: &mut Option<PollClosing>) -> Change {
    match closing {
        Some(closing) => {
            closing.closed().await;
            Change::PollClosed
        }
        None => std::future::pending().await,
    }
}

async fn next_outgoing(outgoing: &mut Option<OutgoingChanges>) -> Change {
    match outgoing {
        Some(outgoing) => {
            outgoing.changed().await;
            Change::Outgoing
        }
        None => std::future::pending().await,
    }
}

async fn next_hidden(hidden: &mut Option<broadcast::Receiver<HiddenChange>>) -> Change {
    match hidden {
        Some(hidden) => Change::Hidden(hidden.recv().await),
        None => std::future::pending().await,
    }
}

impl<S, T> SubscriptionSource for Withholding<S>
where
    S: SubscriptionSource<Item = Fed<T>>,
    T: Send + 'static,
{
    type Item = Fed<T>;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Self::Item> {
        loop {
            let change = tokio::select! {
                biased;
                received = self.inner.recv() => return received,
                change = next_list(&mut self.blocks) => change,
                change = next_hidden(&mut self.hidden) => change,
                change = next_names(&mut self.names) => change,
                change = next_closed(&mut self.closing) => change,
                change = next_outgoing(&mut self.outgoing) => change,
            };
            match change {
                Change::Blocks(Some(list)) => {
                    self.shown.get().blocked = list
                        .users
                        .into_iter()
                        .map(|user| user.public_key.to_lowercase())
                        .collect();
                    return Received::Item(Fed::Over);
                }
                // The runtime stops: the window ends with it. What was blocked stays left out until then.
                Change::Blocks(None) => self.blocks = None,
                Change::Hidden(Ok(change))
                    if change.account_id_hex.eq_ignore_ascii_case(&self.owner)
                        && change.group_id_hex.eq_ignore_ascii_case(&self.group) =>
                {
                    self.read_hidden();
                    return Received::Item(Fed::Over);
                }
                Change::Hidden(Ok(_)) => {}
                // Some were missed: one of them may have been for this window.
                Change::Hidden(Err(RecvError::Lagged(_))) => {
                    self.read_hidden();
                    return Received::Item(Fed::Over);
                }
                Change::Hidden(Err(RecvError::Closed)) => self.hidden = None,
                // Some may have been missed, and one of them may have been this account's.
                Change::Names(Ok(owner)) if !owner.eq_ignore_ascii_case(&self.owner) => {}
                Change::Names(Ok(_) | Err(RecvError::Lagged(_))) => {
                    self.read_names();
                    return Received::Item(Fed::Over);
                }
                Change::Names(Err(RecvError::Closed)) => self.names = None,
                Change::PollClosed | Change::Outgoing => return Received::Item(Fed::Over),
            }
        }
    }

    fn revision(item: &Self::Item) -> Option<Revision> {
        S::revision(item)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blocked_person_s_messages_are_withheld_everywhere_and_a_hidden_one_in_its_chat() {
        let withheld = Withheld::new(
            BTreeMap::from([("c0ffee".to_owned(), BTreeSet::from(["ab".repeat(32)]))]),
            ["BB22".to_owned()],
        );
        assert!(withheld.blocks("bb22"));
        assert!(withheld.hides("beef", &"cd".repeat(32), "BB22"));
        assert!(withheld.hides("C0FFEE", &"AB".repeat(32), "aa11"));
        assert!(
            !withheld.hides("beef", &"ab".repeat(32), "aa11"),
            "in another chat"
        );
        assert!(!withheld.hides("c0ffee", &"cd".repeat(32), "aa11"));
        assert!(!Withheld::default().hides("c0ffee", &"ab".repeat(32), "bb22"));
    }
}
