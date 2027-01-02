// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (scheduleRowEnrichment: a
// direct chat's peer has their profile warmed) and Core/ProfileStore.swift (scheduleProfileRefresh,
// runProfileFetchQueue and the negative refresh cooldown)
//! The other person of a direct chat whose profile this device does not have, as on a newly linked device that brought
//! the chat with it: their profile is fetched while a window of the chat list shows the row, so that MDK can name it.
//! One that is not found is asked for again after a minute, then after twice as long each time, at most an hour.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use marmot_app as app;

use crate::{
    Core,
    subscriptions::{Received, Revision, SubscriptionSource},
};

const INITIAL_COOLDOWN_MS: i64 = 60_000;
const MAXIMUM_COOLDOWN_MS: i64 = 3_600_000;
/// How many people not found are remembered: past it, those whose wait is over go, then those that end first.
const MAXIMUM_COOLDOWN_ENTRIES: usize = 1024;

/// How long to wait before asking again after the `attempt`th time a profile was not found, as
/// `negativeRefreshCooldown(forAttempt:)`.
pub fn cooldown_ms(attempt: u32) -> i64 {
    let shift = attempt.saturating_sub(1).min(10);
    (INITIAL_COOLDOWN_MS << shift).min(MAXIMUM_COOLDOWN_MS)
}

/// The people whose profile the rows lack, in lowercase: MDK fell back for a direct chat's title.
pub fn peers_to_warm(rows: &[app::PresentedChatRow]) -> Vec<String> {
    let mut peers: Vec<String> = Vec::new();
    for row in rows {
        let direct = row.row.conversation_kind == app::ChatConversationKind::Direct;
        if !direct || row.presentation.title_source != app::PresentationSource::PeerFallback {
            continue;
        }
        let Some(peer) = row.presentation.peer_id.as_deref() else {
            continue;
        };
        let peer = peer.to_ascii_lowercase();
        if !peers.contains(&peer) {
            peers.push(peer);
        }
    }
    peers
}

/// What asking for a profile came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fetched {
    Found,
    NotFound,
    /// Nobody could be asked, or the asking failed: that is not a profile that was not found, so it is not held back.
    Failed,
}

#[derive(Clone, Copy)]
struct Cooldown {
    attempts: u32,
    retry_at_ms: i64,
}

#[derive(Default)]
struct State {
    fetching: HashSet<String>,
    cooldowns: HashMap<String, Cooldown>,
}

/// One for the device: which profiles are being fetched, and which were not found and when to ask again.
#[derive(Default)]
pub struct Warmup(Mutex<State>);

impl Warmup {
    /// Whether `id` is to be asked for now: it is not being fetched and was not just not found. From then it is being
    /// fetched, until [`Warmup::done`].
    pub fn begin(&self, id: &str, now_ms: i64) -> bool {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let waiting = state
            .cooldowns
            .get(id)
            .is_some_and(|cooldown| now_ms < cooldown.retry_at_ms);
        if waiting || state.fetching.contains(id) {
            return false;
        }
        state.fetching.insert(id.to_owned())
    }

    /// What asking for `id` came to.
    pub fn done(&self, id: &str, fetched: Fetched, now_ms: i64) {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.fetching.remove(id);
        match fetched {
            Fetched::Found => {
                state.cooldowns.remove(id);
            }
            Fetched::NotFound => state.not_found(id, now_ms),
            Fetched::Failed => {}
        }
    }
}

impl State {
    fn not_found(&mut self, id: &str, now_ms: i64) {
        let attempts = self
            .cooldowns
            .get(id)
            .map_or(0, |cooldown| cooldown.attempts)
            + 1;
        let retry_at_ms = now_ms.saturating_add(cooldown_ms(attempts));
        self.cooldowns.insert(
            id.to_owned(),
            Cooldown {
                attempts,
                retry_at_ms,
            },
        );
        if self.cooldowns.len() <= MAXIMUM_COOLDOWN_ENTRIES {
            return;
        }
        self.cooldowns
            .retain(|_, cooldown| cooldown.retry_at_ms > now_ms);
        let overflow = self
            .cooldowns
            .len()
            .saturating_sub(MAXIMUM_COOLDOWN_ENTRIES);
        if overflow == 0 {
            return;
        }
        let mut ends: Vec<(i64, String)> = self
            .cooldowns
            .iter()
            .map(|(key, cooldown)| (cooldown.retry_at_ms, key.clone()))
            .collect();
        ends.sort();
        for (_, key) in ends.into_iter().take(overflow) {
            self.cooldowns.remove(&key);
        }
    }
}

/// Asks for the profiles `rows` lack that are not being fetched or were not just not found. MDK names the rows again
/// once a profile is in its directory.
pub fn warm(core: &Core, rows: &[app::PresentedChatRow]) {
    let now = crate::backup::now_ms();
    for peer in peers_to_warm(rows) {
        if !core.warmup().begin(&peer, now) {
            continue;
        }
        let core = core.clone();
        tokio::spawn(async move {
            let fetched = match crate::api::people::refresh_profile(&core, peer.clone()).await {
                Ok(person) if person.profile.is_some() => Fetched::Found,
                Ok(_) => Fetched::NotFound,
                Err(_) => Fetched::Failed,
            };
            core.warmup().done(&peer, fetched, crate::backup::now_ms());
        });
    }
}

/// A window of the chat list that has the profiles its rows lack asked for, each time it changes.
pub struct Warming<S> {
    native: S,
    core: Core,
}

impl<S> Warming<S> {
    pub fn new(native: S, core: Core) -> Self {
        Self { native, core }
    }
}

impl<S> SubscriptionSource for Warming<S>
where
    S: SubscriptionSource<Item = app::ChatListWindowSnapshot>,
{
    type Item = app::ChatListWindowSnapshot;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Self::Item> {
        let received = self.native.recv().await;
        if let Received::Item(snapshot) = &received {
            warm(&self.core, &snapshot.rows);
        }
        received
    }

    fn revision(item: &Self::Item) -> Option<Revision> {
        S::revision(item)
    }
}

#[cfg(test)]
#[path = "warmup_tests.rs"]
mod tests;
