// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/ChatList/AccountAttentionViewModel.swift and
// whitenoise-mac/whitenoise-mac/Core/Notifications/ApplicationBadgeCountProjection.swift; the rows' counts and the sum of
// the others from whitenoise-ios/whitenoise-ios/Settings/AccountsView.swift (unreadBadgeCount) and
// whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarProfileSwitcherView.swift (SidebarProfileAttentionSummary)
//! Unread counts of every account, what the switcher's rows and the way to it show, and the app icon's badge.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
};

use marmot_app::{
    AccountAttentionSnapshot, AccountAttentionState as NativeState, AccountAttentionTotal,
    AccountAttentionUnavailable as NativeUnavailable,
};
use serde::Serialize;
use specta::Type;
use tokio::sync::watch;

use crate::{
    ipc::redact,
    radio::overlay::{Fed, fed},
    session::root::RootView,
    subscriptions::{Received, Revision, SubscriptionSource},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AccountAttentionUnavailable {
    Preparing,
    ReadFailed,
    Resetting,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AccountAttentionState {
    Ready {
        unread_count: u32,
        unread_mention_count: u32,
        unread_conversations: u32,
        /// Pending invitations and chats marked unread by hand.
        attention_only_conversations: u32,
        has_unread: bool,
        /// What the account's own badge shows.
        badge_count: u32,
    },
    /// Not known now. It is not zero.
    Unavailable { reason: AccountAttentionUnavailable },
}
redact!(AccountAttentionState);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountAttentionEntry {
    pub account_id_hex: String,
    pub state: AccountAttentionState,
    /// The count on the account's row; none hides it. Attention without unread messages counts as one.
    pub row_count: Option<u32>,
}
redact!(AccountAttentionEntry);

/// The signed-in accounts. Each one replaces the one before.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountAttention {
    pub accounts: Vec<AccountAttentionEntry>,
    /// The app icon's badge. None while it is not known.
    pub application_badge_count: Option<u32>,
    /// What is unread in the signed-in accounts other than the active one, which the way to the profiles shows while
    /// their list is closed. An account whose count is not known adds nothing.
    pub elsewhere: u32,
}
redact!(AccountAttention);

/// Keeps every account's last known total, so that one that is unavailable for a moment does not blank the badge. Clones
/// share them, across subscriptions.
#[derive(Clone, Default)]
pub struct AttentionProjection {
    last_ready: Arc<Mutex<HashMap<String, AccountAttentionTotal>>>,
}

impl AttentionProjection {
    /// `active` is the active account's id in hex.
    pub fn project(
        &self,
        snapshot: AccountAttentionSnapshot,
        active: Option<&str>,
    ) -> AccountAttention {
        let mut last_ready = self
            .last_ready
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut known = HashMap::new();
        let mut badge = Some(0u64);
        let mut elsewhere = 0u32;
        let accounts = snapshot
            .accounts
            .into_iter()
            .map(|entry| {
                let id = entry.account_id_hex.to_lowercase();
                let (state, total) = match entry.state {
                    NativeState::Ready(total) => (ready(&total), Some(total)),
                    NativeState::Unavailable(reason) => (
                        AccountAttentionState::Unavailable {
                            reason: reason.into(),
                        },
                        last_ready.get(&id).copied(),
                    ),
                };
                badge = badge
                    .zip(total)
                    .map(|(sum, total)| sum.saturating_add(contribution(&total)));
                if let Some(total) = total {
                    known.insert(id.clone(), total);
                }
                let row_count = row_count(&state);
                if !active.is_some_and(|active| active.eq_ignore_ascii_case(&id)) {
                    elsewhere = elsewhere.saturating_add(row_count.unwrap_or(0));
                }
                AccountAttentionEntry {
                    account_id_hex: id,
                    state,
                    row_count,
                }
            })
            .collect();
        *last_ready = known;
        AccountAttention {
            accounts,
            application_badge_count: badge.map(count),
            elsewhere,
        }
    }
}

fn row_count(state: &AccountAttentionState) -> Option<u32> {
    match *state {
        AccountAttentionState::Ready {
            has_unread: true,
            unread_count,
            ..
        } => Some(unread_count.max(1)),
        _ => None,
    }
}

/// MDK's attention, and the root's changes of the active account: what is unread elsewhere is told again then.
pub struct FollowingActive<S> {
    native: S,
    root: Option<watch::Receiver<RootView>>,
    active: Option<String>,
}

impl<S> FollowingActive<S> {
    pub fn new(native: S, mut root: watch::Receiver<RootView>) -> Self {
        let active = root
            .borrow_and_update()
            .active_account_id()
            .map(str::to_owned);
        Self {
            native,
            root: Some(root),
            active,
        }
    }
}

impl<S: SubscriptionSource> SubscriptionSource for FollowingActive<S>
where
    S::Item: Send,
{
    type Item = Fed<S::Item>;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Self::Item> {
        loop {
            let Some(root) = self.root.as_mut() else {
                return fed(self.native.recv().await);
            };
            tokio::select! {
                biased;
                received = self.native.recv() => return fed(received),
                changed = root.changed() => {
                    if changed.is_err() {
                        self.root = None;
                        continue;
                    }
                    let active = root.borrow_and_update().active_account_id().map(str::to_owned);
                    if active != self.active {
                        self.active = active;
                        return Received::Item(Fed::Over);
                    }
                }
            }
        }
    }

    fn revision(item: &Self::Item) -> Option<Revision> {
        match item {
            Fed::Native(item) => S::revision(item),
            // MDK's state is the one before: the front end gets it again, with the other active account.
            Fed::Over => None,
        }
    }
}

impl From<NativeUnavailable> for AccountAttentionUnavailable {
    fn from(value: NativeUnavailable) -> Self {
        match value {
            NativeUnavailable::Preparing => Self::Preparing,
            NativeUnavailable::ReadFailed => Self::ReadFailed,
            NativeUnavailable::Resetting => Self::Resetting,
        }
    }
}

fn ready(total: &AccountAttentionTotal) -> AccountAttentionState {
    AccountAttentionState::Ready {
        unread_count: count(total.unread_count),
        unread_mention_count: count(total.unread_mention_count),
        unread_conversations: count(total.unread_conversations),
        attention_only_conversations: count(total.attention_only_conversations),
        has_unread: total.has_unread(),
        badge_count: count(contribution(total)),
    }
}

/// MDK's badge, and never less than one while a conversation is unread.
fn contribution(total: &AccountAttentionTotal) -> u64 {
    let sum = total
        .unread_count
        .saturating_add(total.attention_only_conversations);
    if sum == 0 && total.unread_conversations > 0 {
        1
    } else {
        sum
    }
}

fn count(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn total(unread: u64, conversations: u64, attention_only: u64) -> NativeState {
        NativeState::Ready(AccountAttentionTotal {
            unread_count: unread,
            unread_mention_count: 0,
            unread_conversations: conversations,
            attention_only_conversations: attention_only,
        })
    }

    fn snapshot(states: &[(&str, NativeState)]) -> AccountAttentionSnapshot {
        AccountAttentionSnapshot {
            subscription_generation: "g".to_owned(),
            sequence: 0,
            accounts: states
                .iter()
                .map(|(id, state)| marmot_app::AccountAttentionEntry {
                    account_id_hex: (*id).to_owned(),
                    state: state.clone(),
                })
                .collect(),
        }
    }

    const UNAVAILABLE: NativeState = NativeState::Unavailable(NativeUnavailable::ReadFailed);

    #[test]
    fn the_badge_adds_messages_and_what_only_needs_attention() {
        let projection = AttentionProjection::default();
        let shown = projection.project(
            snapshot(&[("a", total(3, 2, 1)), ("b", total(0, 0, 0))]),
            None,
        );
        assert_eq!(shown.application_badge_count, Some(4));
        assert_eq!(
            projection
                .project(snapshot(&[]), None)
                .application_badge_count,
            Some(0)
        );
    }

    #[test]
    fn an_unread_conversation_counts_for_one_at_least() {
        assert_eq!(
            contribution(&AccountAttentionTotal {
                unread_conversations: 2,
                ..Default::default()
            }),
            1
        );
    }

    #[test]
    fn counts_saturate() {
        let shown = AttentionProjection::default().project(
            snapshot(&[("a", total(u64::MAX, 1, 1)), ("b", total(1, 1, 0))]),
            None,
        );
        assert_eq!(shown.application_badge_count, Some(u32::MAX));
    }

    #[test]
    fn an_unavailable_account_keeps_its_last_total_in_the_badge_but_is_not_shown_as_zero() {
        let projection = AttentionProjection::default();
        assert_eq!(
            projection
                .project(snapshot(&[("a", UNAVAILABLE)]), None)
                .application_badge_count,
            None,
            "never known"
        );
        projection.project(snapshot(&[("a", total(5, 1, 0))]), None);
        let shown = projection
            .clone()
            .project(snapshot(&[("A", UNAVAILABLE), ("b", total(1, 1, 0))]), None);
        assert_eq!(shown.application_badge_count, Some(6));
        assert_eq!(
            serde_json::to_value(&shown.accounts[0]).expect("serialise"),
            json!({
                "accountIdHex": "a",
                "state": { "type": "unavailable", "reason": "readFailed" },
                "rowCount": null
            })
        );
        // Gone from the list is gone from the memory.
        projection.project(snapshot(&[]), None);
        let again = projection.project(snapshot(&[("a", UNAVAILABLE)]), None);
        assert_eq!(again.application_badge_count, None);
    }

    #[test]
    fn a_ready_account_is_in_camel_case_and_not_in_debug_output() {
        let shown =
            AttentionProjection::default().project(snapshot(&[("a", total(2, 1, 0))]), None);
        assert_eq!(
            serde_json::to_value(&shown).expect("serialise"),
            json!({
                "accounts": [{ "accountIdHex": "a", "state": {
                    "type": "ready", "unreadCount": 2, "unreadMentionCount": 0, "unreadConversations": 1,
                    "attentionOnlyConversations": 0, "hasUnread": true, "badgeCount": 2
                }, "rowCount": 2 }],
                "applicationBadgeCount": 2,
                "elsewhere": 2
            })
        );
        assert_eq!(format!("{shown:?}"), "AccountAttention { .. }");
    }

    #[test]
    fn every_reason_has_its_own_name() {
        for (native, wire) in [
            (NativeUnavailable::Preparing, "preparing"),
            (NativeUnavailable::ReadFailed, "readFailed"),
            (NativeUnavailable::Resetting, "resetting"),
        ] {
            let reason = AccountAttentionUnavailable::from(native);
            assert_eq!(serde_json::to_value(reason).expect("serialise"), wire);
        }
    }
    #[test]
    fn a_row_counts_what_is_unread_and_the_others_add_up_without_the_active_one() {
        // After what was the page's src/features/settings/account/rules.test.ts.
        let states = [
            ("aa", total(9, 1, 0)),
            ("bb", total(3, 1, 0)),
            // An unread conversation without a count counts for one; an account whose count is not known, for nothing.
            ("cc", total(0, 1, 0)),
            ("dd", UNAVAILABLE),
            ("ee", total(0, 0, 0)),
        ];
        let projection = AttentionProjection::default();
        let shown = projection.project(snapshot(&states), Some("AA"));
        let rows: Vec<_> = shown.accounts.iter().map(|entry| entry.row_count).collect();
        assert_eq!(rows, [Some(9), Some(3), Some(1), None, None]);
        assert_eq!(shown.elsewhere, 4);
        assert_eq!(
            projection.project(snapshot(&states), Some("bb")).elsewhere,
            10
        );
        assert_eq!(projection.project(snapshot(&states), None).elsewhere, 13);
        assert_eq!(projection.project(snapshot(&[]), Some("aa")).elsewhere, 0);
    }

    /// MDK's snapshots, as a test sends them.
    struct Native(tokio::sync::mpsc::UnboundedReceiver<AccountAttentionSnapshot>);

    impl SubscriptionSource for Native {
        type Item = AccountAttentionSnapshot;
        const IN_FLIGHT: usize = 1;

        async fn recv(&mut self) -> Received<AccountAttentionSnapshot> {
            self.0
                .recv()
                .await
                .map_or(Received::Ended(None), Received::Item)
        }
    }

    fn root_view(active: Option<&str>, version: u64) -> RootView {
        use crate::session::root::{RootAccount, RootPhase, RootPresentation, RootProfiles};
        let account = |id: &str| RootAccount {
            account_ref: format!("ref-{id}"),
            account_id_hex: id.to_owned(),
            display_name: id.to_owned(),
            picture_url: None,
            signed_out: false,
            key_missing: false,
        };
        RootView {
            version: crate::ipc::U64Text(version),
            phase: RootPhase::Ready,
            presentation: RootPresentation::Main,
            accounts: vec![account("a"), account("b")],
            active_account_ref: active.map(|id| format!("ref-{id}")),
            setup: None,
            profiles: RootProfiles::default(),
        }
    }

    #[tokio::test]
    async fn another_active_account_tells_the_attention_again_and_the_same_one_does_not() {
        let (native, updates) = tokio::sync::mpsc::unbounded_channel();
        let (root, follow) = watch::channel(root_view(Some("a"), 1));
        let mut source = FollowingActive::new(Native(updates), follow);
        // The same account in a newer view says nothing; another one does.
        root.send_replace(root_view(Some("a"), 2));
        root.send_replace(root_view(Some("b"), 3));
        assert!(matches!(source.recv().await, Received::Item(Fed::Over)));
        native.send(snapshot(&[])).expect("sent");
        assert!(matches!(
            source.recv().await,
            Received::Item(Fed::Native(_))
        ));
        // Without the root, MDK's go on.
        drop(root);
        native.send(snapshot(&[])).expect("sent");
        assert!(matches!(
            source.recv().await,
            Received::Item(Fed::Native(_))
        ));
        drop(native);
        assert!(matches!(source.recv().await, Received::Ended(None)));
    }
}
