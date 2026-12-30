// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/ChatList/AccountAttentionViewModel.swift and
// whitenoise-mac/whitenoise-mac/Core/Notifications/ApplicationBadgeCountProjection.swift
//! Unread counts of every account, and the app icon's badge.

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

use crate::ipc::redact;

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
}
redact!(AccountAttentionEntry);

/// The signed-in accounts. Each one replaces the one before.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountAttention {
    pub accounts: Vec<AccountAttentionEntry>,
    /// The app icon's badge. None while it is not known.
    pub application_badge_count: Option<u32>,
}
redact!(AccountAttention);

/// Keeps every account's last known total, so that one that is unavailable for a moment does not blank the badge. Clones
/// share them, across subscriptions.
#[derive(Clone, Default)]
pub struct AttentionProjection {
    last_ready: Arc<Mutex<HashMap<String, AccountAttentionTotal>>>,
}

impl AttentionProjection {
    pub fn project(&self, snapshot: AccountAttentionSnapshot) -> AccountAttention {
        let mut last_ready = self
            .last_ready
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut known = HashMap::new();
        let mut badge = Some(0u64);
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
                AccountAttentionEntry {
                    account_id_hex: id,
                    state,
                }
            })
            .collect();
        *last_ready = known;
        AccountAttention {
            accounts,
            application_badge_count: badge.map(count),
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
        let shown = projection.project(snapshot(&[("a", total(3, 2, 1)), ("b", total(0, 0, 0))]));
        assert_eq!(shown.application_badge_count, Some(4));
        assert_eq!(
            projection.project(snapshot(&[])).application_badge_count,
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
        let shown = AttentionProjection::default().project(snapshot(&[
            ("a", total(u64::MAX, 1, 1)),
            ("b", total(1, 1, 0)),
        ]));
        assert_eq!(shown.application_badge_count, Some(u32::MAX));
    }

    #[test]
    fn an_unavailable_account_keeps_its_last_total_in_the_badge_but_is_not_shown_as_zero() {
        let projection = AttentionProjection::default();
        assert_eq!(
            projection
                .project(snapshot(&[("a", UNAVAILABLE)]))
                .application_badge_count,
            None,
            "never known"
        );
        projection.project(snapshot(&[("a", total(5, 1, 0))]));
        let shown = projection
            .clone()
            .project(snapshot(&[("A", UNAVAILABLE), ("b", total(1, 1, 0))]));
        assert_eq!(shown.application_badge_count, Some(6));
        assert_eq!(
            serde_json::to_value(&shown.accounts[0]).expect("serialise"),
            json!({ "accountIdHex": "a", "state": { "type": "unavailable", "reason": "readFailed" } })
        );
        // Gone from the list is gone from the memory.
        projection.project(snapshot(&[]));
        let again = projection.project(snapshot(&[("a", UNAVAILABLE)]));
        assert_eq!(again.application_badge_count, None);
    }

    #[test]
    fn a_ready_account_is_in_camel_case_and_not_in_debug_output() {
        let shown = AttentionProjection::default().project(snapshot(&[("a", total(2, 1, 0))]));
        assert_eq!(
            serde_json::to_value(&shown).expect("serialise"),
            json!({
                "accounts": [{ "accountIdHex": "a", "state": {
                    "type": "ready", "unreadCount": 2, "unreadMentionCount": 0, "unreadConversations": 1,
                    "attentionOnlyConversations": 0, "hasUnread": true, "badgeCount": 2
                } }],
                "applicationBadgeCount": 2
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
}
