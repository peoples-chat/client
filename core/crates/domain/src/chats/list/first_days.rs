// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no first-day card and no invite links.
//! The first days of a profile (#396, boards 7.1.7, 7.2.4 and 7.1.12): how many chats it has besides its note to self,
//! counted up to three in the newest active and archived chats, and the card about people while it has fewer: "Bring your
//! people" without an invite out, "Your invite is out" with the days it has left while the newest is open, "Bring more of
//! your people" once somebody joined with one. The chat list shows "Get set up" while the note is the only chat.

use std::{future::Future, pin::Pin, sync::Arc, time::Duration};

use marmot_app::ChatListWindowSnapshot as Snapshot;
use serde::Serialize;
use specta::Type;
use tokio::sync::broadcast;

use crate::{
    invites::{Invite, InviteState},
    ipc::redact,
    subscriptions::{Received, SubscriptionSource},
};

/// The card about people ends when the profile has this many chats besides its note to self.
pub const PEOPLE_CARD_UNTIL: u8 = 3;

/// One more than the card needs: the note to self may be among the first rows.
pub const COUNTED_ROWS: usize = PEOPLE_CARD_UNTIL as usize + 1;

const HOUR_MS: i64 = 60 * 60 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;

/// What the card about people says.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PeopleCard {
    /// No invite is out: Invite makes a link.
    Bring,
    /// The newest invite is out and unused: Share again hands on its link.
    Out { invite: Invite, days_left: u32 },
    /// Somebody joined with one: Invite makes a new link.
    More,
}
redact!(PeopleCard);

/// What the chat list of a new profile shows.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FirstDays {
    /// How many chats the profile has besides its note to self, up to three; none while it is not known.
    pub others: Option<u8>,
    /// The card about people, while there are fewer than three.
    pub card: Option<PeopleCard>,
}
redact!(FirstDays);

/// The card for the account's invites, the newest first, at `now`, and when it changes by itself: the newest runs out,
/// or its days left count down. "Bring your people" when there are none: it is never wrong to offer a new link.
pub fn people_card(invites: &[Invite], now: i64) -> (PeopleCard, Option<i64>) {
    if let Some(newest) = invites.first()
        && newest.state == InviteState::Open
        && newest.expires_at_ms.0 > now
    {
        let left = newest.expires_at_ms.0 - now;
        let days_left = u32::try_from((left + DAY_MS - 1) / DAY_MS)
            .unwrap_or(u32::MAX)
            .max(1);
        let next = newest.expires_at_ms.0.min(now + HOUR_MS);
        let card = PeopleCard::Out {
            invite: newest.clone(),
            days_left,
        };
        return (card, Some(next));
    }
    let used = invites
        .iter()
        .any(|invite| invite.state == InviteState::Used);
    (
        if used {
            PeopleCard::More
        } else {
            PeopleCard::Bring
        },
        None,
    )
}

/// How many of `rows` are chats besides the note to self, up to three.
pub fn others(rows: &[(String, String)], note: impl Fn(&str, &str) -> bool) -> u8 {
    let count = rows.iter().filter(|(id, name)| !note(id, name)).count();
    u8::try_from(count)
        .unwrap_or(u8::MAX)
        .min(PEOPLE_CARD_UNTIL)
}

/// The ids and stored names of a window's rows.
pub fn rows_of(snapshot: &Snapshot) -> Vec<(String, String)> {
    super::notes::names(snapshot)
}

type Reading<T> = Pin<Box<dyn Future<Output = T> + Send>>;
/// Counts the chats besides the note among the ids and names of rows.
pub type Count = Arc<dyn Fn(Vec<(String, String)>) -> Reading<u8> + Send + Sync>;
/// Reads the account's invites, the newest first.
pub type ReadInvites = Arc<dyn Fn() -> Reading<Vec<Invite>> + Send + Sync>;

/// What the source reads: how many of some rows are chats besides the note, the invites, and the time.
pub struct Reads {
    pub others: Count,
    pub invites: ReadInvites,
    pub now: Arc<dyn Fn() -> i64 + Send + Sync>,
}

/// The two windows of the newest chats, the account's invites as they change, and the clock, as one state.
pub struct FirstDaysSource<S> {
    chats: S,
    archived: S,
    invite_changes: broadcast::Receiver<String>,
    account: String,
    reads: Reads,
    rows: [Vec<(String, String)>; 2],
    others: u8,
    invites: Vec<Invite>,
    /// When the card changes by itself.
    next: Option<i64>,
    /// What was given last: the same again is not given.
    last: Option<FirstDays>,
}

impl<S: SubscriptionSource<Item = Snapshot>> FirstDaysSource<S> {
    /// The source, and what it shows first. `invite_changes` is followed before anything is read, so that no change falls
    /// between.
    pub async fn new(
        (chats, first_chats): (S, Snapshot),
        (archived, first_archived): (S, Snapshot),
        invite_changes: broadcast::Receiver<String>,
        account: String,
        reads: Reads,
    ) -> (Self, FirstDays) {
        let rows = [rows_of(&first_chats), rows_of(&first_archived)];
        let mut source = Self {
            chats,
            archived,
            invite_changes,
            account,
            reads,
            rows,
            others: 0,
            invites: Vec::new(),
            next: None,
            last: None,
        };
        source.count().await;
        source.invites = (source.reads.invites)().await;
        let first = source.state();
        source.last = Some(first.clone());
        (source, first)
    }

    async fn count(&mut self) {
        let rows = self.rows.concat();
        self.others = (self.reads.others)(rows).await;
    }

    fn state(&mut self) -> FirstDays {
        let (card, next) = people_card(&self.invites, (self.reads.now)());
        let shown = self.others < PEOPLE_CARD_UNTIL;
        self.next = next.filter(|_| shown);
        FirstDays {
            others: Some(self.others),
            card: shown.then_some(card),
        }
    }

    /// How long until the card changes by itself; a long while when it does not.
    fn wait(&self) -> Duration {
        let Some(next) = self.next else {
            return Duration::from_secs(365 * 24 * 60 * 60);
        };
        let left = u64::try_from(next - (self.reads.now)()).unwrap_or(0);
        // A timer may fire a little before the clock reaches its time: never less than a second.
        Duration::from_millis(left.max(1000))
    }
}

impl<S: SubscriptionSource<Item = Snapshot>> SubscriptionSource for FirstDaysSource<S> {
    type Item = FirstDays;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<FirstDays> {
        loop {
            let wait = self.wait();
            let timer = self.next.is_some();
            tokio::select! {
                received = self.chats.recv() => match received {
                    Received::Item(snapshot) => {
                        self.rows[0] = rows_of(&snapshot);
                        self.count().await;
                    }
                    Received::Failed(error) => return Received::Failed(error),
                    Received::Ended(error) => return Received::Ended(error),
                },
                received = self.archived.recv() => match received {
                    Received::Item(snapshot) => {
                        self.rows[1] = rows_of(&snapshot);
                        self.count().await;
                    }
                    Received::Failed(error) => return Received::Failed(error),
                    Received::Ended(error) => return Received::Ended(error),
                },
                changed = self.invite_changes.recv() => match changed {
                    Ok(account) if !account.eq_ignore_ascii_case(&self.account) => continue,
                    // Missed some: read them again.
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {
                        self.invites = (self.reads.invites)().await;
                    }
                    Err(broadcast::error::RecvError::Closed) => return Received::Ended(None),
                },
                () = tokio::time::sleep(wait), if timer => {}
            }
            let state = self.state();
            if self.last.as_ref() != Some(&state) {
                self.last = Some(state.clone());
                return Received::Item(state);
            }
        }
    }
}

#[cfg(test)]
#[path = "first_days_tests.rs"]
mod tests;
