// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (the window's states), with the
// groups of MDK's Left view shown among the chats, as the design's chat list draws a group you left (5.2.1); White Noise
// keeps them behind its Left filter; and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/
// ChatFolderQuery.kt (the tabs: a group is a chat that is not direct, so one whose kind is not known yet stays with them).
//! One window of the chats with the groups the account left among them.
//!
//! MDK's Chats and Left views never hold the same chat, and order their rows alike: pinned first by their place, then the
//! newest activity, then the group id (storage-sqlite's chat_list/pages.rs). The left groups are merged into the chats'
//! window where they fall within it. The merged window counts its own sequences; each stands for the two windows' own.

use std::{
    cmp::Ordering,
    collections::VecDeque,
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app::{
    self as app, ChatListAnchorOutcome as Anchor, ChatListPageDirection, ChatListWindowError,
    ChatListWindowHandle, ChatListWindowSnapshot as Snapshot,
};
use serde::Deserialize;
use specta::Type;

use super::query::{ChatListCondition, ChatListFilterNode, ChatListView, ChatListViewQuery};
use crate::{
    ipc::redact,
    subscriptions::{Received, Revision, SubscriptionSource},
};

/// A tab of the chat list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatsTab {
    All,
    /// The chats of two.
    Direct,
    /// The others; a chat whose kind is still unknown is one of them.
    Groups,
    Archived,
}

impl ChatsTab {
    /// The tab's chats: the view and what narrows it.
    pub fn query(self) -> ChatListViewQuery {
        let direct = ChatListFilterNode::Condition {
            condition: ChatListCondition::Direct,
        };
        let (view, filter) = match self {
            Self::All => (ChatListView::Chats, vec![]),
            Self::Direct => (ChatListView::Chats, vec![direct]),
            Self::Groups => (
                ChatListView::Chats,
                vec![ChatListFilterNode::Not { child: 1 }, direct],
            ),
            Self::Archived => (ChatListView::Archived, vec![]),
        };
        ChatListViewQuery { view, filter }
    }
}

/// What a window of the chat list shows.
#[derive(Clone, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatsShown {
    /// A tab, with the groups the account left that its filter matches among the chats.
    Tab { tab: ChatsTab },
    /// What a search found, as `searchChats` gave it: the chats, with the groups the account left among them.
    Found {
        chats: Option<ChatListViewQuery>,
        left: Option<ChatListViewQuery>,
    },
}
redact!(ChatsShown);

/// The windows to merge.
pub struct Shown {
    pub chats: Option<ChatListViewQuery>,
    pub left: Option<ChatListViewQuery>,
    /// Whether the left groups shown are the archived ones (a declined invitation is) or the others.
    pub archived: bool,
}

impl ChatsShown {
    pub fn windows(self) -> Shown {
        match self {
            Self::Tab { tab } => {
                let chats = tab.query();
                let left = ChatListViewQuery {
                    view: ChatListView::Left,
                    filter: chats.filter.clone(),
                };
                Shown {
                    chats: Some(chats),
                    left: Some(left),
                    archived: tab == ChatsTab::Archived,
                }
            }
            Self::Found { chats, left } => Shown {
                chats,
                left,
                archived: false,
            },
        }
    }
}

/// MDK's order of rows in every view.
pub fn row_order(a: &app::PresentedChatRow, b: &app::PresentedChatRow) -> Ordering {
    let (a, b) = (&a.row, &b.row);
    b.pinned
        .cmp(&a.pinned)
        .then_with(|| {
            if a.pinned {
                a.pinned_position
                    .unwrap_or(0)
                    .cmp(&b.pinned_position.unwrap_or(0))
            } else {
                Ordering::Equal
            }
        })
        .then_with(|| b.activity_sort_at.cmp(&a.activity_sort_at))
        .then_with(|| a.group_id_hex.cmp(&b.group_id_hex))
}

/// The chats of `chats` with the left groups of `left` among them: the archived ones when `archived`, the others when
/// not. Declining an invitation leaves the group and archives it (marmot-app's `decline_group_invite`), so a declined
/// request is not among the chats. A left group above the first row of a window that has more before it, or below the
/// last row of one that has more after it, waits until the chats' window reaches it. The order of each window is kept as
/// MDK gave it. Without `chats` there are only the left groups.
pub fn merged(chats: Option<&Snapshot>, left: &Snapshot, archived: bool) -> Snapshot {
    let Some(chats) = chats else {
        let rows = left
            .rows
            .iter()
            .filter(|row| row.row.archived == archived)
            .cloned()
            .collect();
        // What a search found among the chats, of which only left groups matched.
        return Snapshot {
            view: app::ChatListView::Chats,
            rows,
            has_more_before: false,
            anchor: Anchor::Top,
            ..left.clone()
        };
    };
    let first = chats.rows.first();
    let last = chats.rows.last();
    let mut within = left
        .rows
        .iter()
        .filter(|row| {
            if row.row.archived != archived {
                return false;
            }
            let (Some(first), Some(last)) = (first, last) else {
                return !chats.has_more_before && !chats.has_more_after;
            };
            !(chats.has_more_before && row_order(row, first).is_lt()
                || chats.has_more_after && row_order(row, last).is_gt())
        })
        .peekable();
    let mut rows = Vec::with_capacity(chats.rows.len() + left.rows.len());
    for row in &chats.rows {
        while let Some(early) = within.next_if(|early| row_order(early, row).is_lt()) {
            rows.push(early.clone());
        }
        rows.push(row.clone());
    }
    rows.extend(within.cloned());
    let anchor = match &chats.anchor {
        Anchor::Retained { group_id_hex, .. } | Anchor::Recovered { group_id_hex, .. } => {
            let place = rows
                .iter()
                .position(|row| row.row.group_id_hex == *group_id_hex);
            match (place, &chats.anchor) {
                (Some(index), Anchor::Retained { .. }) => Anchor::Retained {
                    group_id_hex: group_id_hex.clone(),
                    index,
                },
                (Some(index), _) => Anchor::Recovered {
                    group_id_hex: group_id_hex.clone(),
                    index,
                },
                (None, anchor) => anchor.clone(),
            }
        }
        anchor => anchor.clone(),
    };
    Snapshot {
        rows,
        anchor,
        has_more_after: chats.has_more_after || left.has_more_after,
        ..chats.clone()
    }
}

/// The chat of the chats' own rows nearest to `group_id_hex` among the merged rows, first at it and below it, then above.
/// The chats' window keeps the rows around it.
pub fn nearest_chat(
    rows: &[app::PresentedChatRow],
    chats: &Snapshot,
    group_id_hex: &str,
) -> Option<String> {
    let own = |row: &&app::PresentedChatRow| {
        chats
            .rows
            .iter()
            .any(|chat| chat.row.group_id_hex == row.row.group_id_hex)
    };
    let at = rows
        .iter()
        .position(|row| row.row.group_id_hex == group_id_hex)
        .unwrap_or(0);
    let (above, below) = rows.split_at(at);
    below
        .iter()
        .chain(above.iter().rev())
        .find(own)
        .map(|row| row.row.group_id_hex.clone())
}

/// How many merged sequences a command may still name.
const REMEMBERED: usize = 16;

/// The two windows as last seen, and the sequences the merged one gave.
struct Sides {
    chats: Option<Snapshot>,
    left: Snapshot,
    archived: bool,
    /// The last merged sequence given.
    sequence: u64,
    /// The merged sequences given last, with the two windows' own: the chats' (none without them) and the left's.
    given: VecDeque<(u64, Option<u64>, u64)>,
}

impl Sides {
    /// The merged window now, under a new sequence.
    fn merge(&mut self) -> Snapshot {
        self.sequence += 1;
        let chats = self.chats.as_ref();
        self.given.push_back((
            self.sequence,
            chats.map(|chats| chats.sequence),
            self.left.sequence,
        ));
        if self.given.len() > REMEMBERED {
            self.given.pop_front();
        }
        Snapshot {
            sequence: self.sequence,
            subscription_generation: self.generation(),
            ..merged(chats, &self.left, self.archived)
        }
    }

    fn generation(&self) -> String {
        let chats = self
            .chats
            .as_ref()
            .map_or("", |chats| &chats.subscription_generation);
        format!("{chats}+{}", self.left.subscription_generation)
    }

    /// The two windows' own sequences that a merged one stands for.
    fn natives(&self, sequence: u64) -> Result<(Option<u64>, u64), ChatListWindowError> {
        self.given
            .iter()
            .find(|(given, ..)| *given == sequence)
            .map(|&(_, chats, left)| (chats, left))
            .ok_or(ChatListWindowError::StaleWindow)
    }

    /// Takes a replacement of one side, unless a command already gave it or a newer one.
    fn take(&mut self, side: Side, snapshot: Snapshot) -> bool {
        let current = match side {
            Side::Chats => self.chats.as_mut(),
            Side::Left => Some(&mut self.left),
        };
        match current {
            Some(current) if current.sequence < snapshot.sequence => {
                *current = snapshot;
                true
            }
            _ => false,
        }
    }
}

#[derive(Clone, Copy)]
enum Side {
    Chats,
    Left,
}

type Shared = Arc<Mutex<Sides>>;

fn lock(sides: &Shared) -> MutexGuard<'_, Sides> {
    sides.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A window of MDK's commands, or one that stands in for it.
pub trait NativeWindow: Clone + Send + Sync + 'static {
    fn page(
        &self,
        sequence: u64,
        direction: ChatListPageDirection,
        count: usize,
    ) -> impl Future<Output = Result<Snapshot, ChatListWindowError>> + Send;
    fn set_visible_anchor(
        &self,
        sequence: u64,
        group_id_hex: &str,
    ) -> impl Future<Output = Result<Snapshot, ChatListWindowError>> + Send;
    fn return_to_top(
        &self,
        sequence: u64,
    ) -> impl Future<Output = Result<Snapshot, ChatListWindowError>> + Send;
}

impl NativeWindow for ChatListWindowHandle {
    async fn page(
        &self,
        sequence: u64,
        direction: ChatListPageDirection,
        count: usize,
    ) -> Result<Snapshot, ChatListWindowError> {
        ChatListWindowHandle::page(self, sequence, direction, count).await
    }

    async fn set_visible_anchor(
        &self,
        sequence: u64,
        group_id_hex: &str,
    ) -> Result<Snapshot, ChatListWindowError> {
        ChatListWindowHandle::set_visible_anchor(self, sequence, group_id_hex).await
    }

    async fn return_to_top(&self, sequence: u64) -> Result<Snapshot, ChatListWindowError> {
        ChatListWindowHandle::return_to_top(self, sequence).await
    }
}

/// The merged window's commands, which go to the window they are for.
#[derive(Clone)]
pub struct WithLeftHandle<W> {
    chats: Option<W>,
    left: W,
    sides: Shared,
}

impl<W: NativeWindow> NativeWindow for WithLeftHandle<W> {
    /// Up goes to the chats; down to the chats while they have more after, then to the left groups, whose window only
    /// grows: it is never anchored, and starts at the top.
    async fn page(
        &self,
        sequence: u64,
        direction: ChatListPageDirection,
        count: usize,
    ) -> Result<Snapshot, ChatListWindowError> {
        let (natives, to_chats) = {
            let sides = lock(&self.sides);
            let more_chats = sides
                .chats
                .as_ref()
                .is_some_and(|chats| chats.has_more_after);
            (
                sides.natives(sequence)?,
                direction == ChatListPageDirection::Backward || more_chats,
            )
        };
        let (chats_sequence, left_sequence) = natives;
        match (&self.chats, chats_sequence) {
            (Some(chats), Some(own)) if to_chats => {
                let snapshot = chats.page(own, direction, count).await?;
                Ok(self.after(Side::Chats, snapshot))
            }
            _ if direction == ChatListPageDirection::Backward => Ok(self.current()),
            _ => {
                let snapshot = self
                    .left
                    .page(left_sequence, ChatListPageDirection::Forward, count)
                    .await?;
                Ok(self.after(Side::Left, snapshot))
            }
        }
    }

    async fn set_visible_anchor(
        &self,
        sequence: u64,
        group_id_hex: &str,
    ) -> Result<Snapshot, ChatListWindowError> {
        let (own, nearest) = {
            let sides = lock(&self.sides);
            let (own, _) = sides.natives(sequence)?;
            let nearest = sides.chats.as_ref().and_then(|chats| {
                let shown = merged(Some(chats), &sides.left, sides.archived);
                nearest_chat(&shown.rows, chats, group_id_hex)
            });
            (own, nearest)
        };
        match (&self.chats, own, nearest) {
            (Some(chats), Some(own), Some(nearest)) => {
                let snapshot = chats.set_visible_anchor(own, &nearest).await?;
                Ok(self.after(Side::Chats, snapshot))
            }
            // Only left groups are shown, which are never anchored.
            _ => Ok(self.current()),
        }
    }

    async fn return_to_top(&self, sequence: u64) -> Result<Snapshot, ChatListWindowError> {
        let (chats_sequence, left_sequence) = lock(&self.sides).natives(sequence)?;
        let chats = async {
            match (&self.chats, chats_sequence) {
                (Some(chats), Some(own)) => chats.return_to_top(own).await.map(Some),
                _ => Ok(None),
            }
        };
        let (chats, left) = tokio::try_join!(chats, self.left.return_to_top(left_sequence))?;
        let mut sides = lock(&self.sides);
        if let Some(chats) = chats {
            sides.take(Side::Chats, chats);
        }
        sides.take(Side::Left, left);
        Ok(sides.merge())
    }
}

impl<W> WithLeftHandle<W> {
    /// The merged window after a command's answer. A newer replacement of that side, already taken, stays.
    fn after(&self, side: Side, snapshot: Snapshot) -> Snapshot {
        let mut sides = lock(&self.sides);
        sides.take(side, snapshot);
        sides.merge()
    }

    /// The merged window as it was last given: a command that changed nothing answers with it.
    fn current(&self) -> Snapshot {
        let sides = lock(&self.sides);
        Snapshot {
            sequence: sides.sequence,
            subscription_generation: sides.generation(),
            ..merged(sides.chats.as_ref(), &sides.left, sides.archived)
        }
    }
}

/// The merged window's replacements, from the two windows'.
pub struct WithLeft<S> {
    chats: Option<S>,
    left: S,
    sides: Shared,
}

impl<S: SubscriptionSource<Item = Snapshot>> WithLeft<S> {
    /// The merged window of `chats` (none when only left groups are shown) and `left`, the first merged snapshot and the
    /// commands. `chats` and `left` come with their windows' first snapshots and commands.
    pub fn new<W: NativeWindow>(
        chats: Option<(S, Snapshot, W)>,
        left: (S, Snapshot, W),
        archived: bool,
    ) -> (Self, Snapshot, WithLeftHandle<W>) {
        let (chats_source, chats_snapshot, chats_window) = match chats {
            Some((source, snapshot, window)) => (Some(source), Some(snapshot), Some(window)),
            None => (None, None, None),
        };
        let (left_source, left_snapshot, left_window) = left;
        let mut sides = Sides {
            chats: chats_snapshot,
            left: left_snapshot,
            archived,
            sequence: 0,
            given: VecDeque::new(),
        };
        let first = sides.merge();
        let sides = Arc::new(Mutex::new(sides));
        let handle = WithLeftHandle {
            chats: chats_window,
            left: left_window,
            sides: sides.clone(),
        };
        let source = Self {
            chats: chats_source,
            left: left_source,
            sides,
        };
        (source, first, handle)
    }
}

impl<S: SubscriptionSource<Item = Snapshot>> SubscriptionSource for WithLeft<S> {
    type Item = Snapshot;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Snapshot> {
        loop {
            let (side, received) = match &mut self.chats {
                Some(chats) => tokio::select! {
                    received = chats.recv() => (Side::Chats, received),
                    received = self.left.recv() => (Side::Left, received),
                },
                None => (Side::Left, self.left.recv().await),
            };
            match received {
                Received::Item(snapshot) => {
                    let mut sides = lock(&self.sides);
                    if sides.take(side, snapshot) {
                        return Received::Item(sides.merge());
                    }
                }
                Received::Failed(error) => return Received::Failed(error),
                Received::Ended(error) => return Received::Ended(error),
            }
        }
    }

    fn revision(item: &Snapshot) -> Option<Revision> {
        S::revision(item)
    }
}

#[cfg(test)]
#[path = "with_left_tests.rs"]
mod tests;
