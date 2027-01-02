// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatListSwipeAction.swift,
// ChatListSwipeActionsPresentation.swift and whitenoise-mac/whitenoise-mac/Core/ChatList/ChatMuteDuration.swift
//! What can be done to a chat from its row, in the order it is offered: MDK's `can…` flags, with the app's own rules over
//! them.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::row::{ChatConversationKind, ChatListRow, ChatListRowActions};

/// One thing a row offers. The page words and draws each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatAction {
    Read,
    Unread,
    Pin,
    Unpin,
    Mute,
    Unmute,
    Archive,
    Unarchive,
    Leave,
    Delete,
}

/// A row's actions: those of its swipes, the first nearest the edge and what a full swipe does, and those of its menu.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RowOffer {
    /// Swiped in from the start.
    pub leading: Vec<ChatAction>,
    /// Swiped in from the end.
    pub trailing: Vec<ChatAction>,
    /// The menu and the sheet, in the design's order (m-chat-actions).
    pub menu: Vec<ChatAction>,
}

/// How long Mute mutes a chat for (ChatMuteDuration.swift), measured by the core's clock.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MuteDuration {
    OneHour,
    EightHours,
    OneWeek,
    /// Until the user unmutes it.
    Indefinitely,
}

const HOUR_MS: i64 = 60 * 60 * 1000;

impl MuteDuration {
    /// When a mute from `now_ms` ends. None: it does not end by itself.
    pub fn until(self, now_ms: i64) -> Option<i64> {
        let length = match self {
            Self::OneHour => HOUR_MS,
            Self::EightHours => 8 * HOUR_MS,
            Self::OneWeek => 7 * 24 * HOUR_MS,
            Self::Indefinitely => return None,
        };
        Some(now_ms.saturating_add(length))
    }
}

/// The order of the design's sheet (m-chat-actions).
const MENU_ORDER: [ChatAction; 10] = [
    ChatAction::Pin,
    ChatAction::Unpin,
    ChatAction::Mute,
    ChatAction::Unmute,
    ChatAction::Read,
    ChatAction::Unread,
    ChatAction::Archive,
    ChatAction::Unarchive,
    ChatAction::Leave,
    ChatAction::Delete,
];

fn chosen(candidates: &[(bool, ChatAction)]) -> Vec<ChatAction> {
    candidates
        .iter()
        .filter(|(may, _)| *may)
        .map(|(_, action)| *action)
        .collect()
}

impl RowOffer {
    /// A chat of two is not left but deleted from this device (Brian, 2026-12-02; m-chat-actions): MDK offers a leave for
    /// it, and keeps it until a leave. The note to self is not left (#395). A leave under way offers neither.
    pub fn of(actions: &ChatListRowActions, row: &ChatListRow, note_to_self: bool) -> Self {
        use ChatAction::*;
        let leading = chosen(&[
            (actions.can_mark_read, Read),
            (actions.can_mark_unread, Unread),
            (actions.can_pin, Pin),
            (actions.can_unpin, Unpin),
        ]);
        let direct = row.conversation_kind == ChatConversationKind::Direct;
        let leaves = actions.can_start_leave && !row.leave_request_pending;
        let trailing = chosen(&[
            (actions.can_restore, Unarchive),
            (
                actions.can_mute || actions.can_unmute,
                if row.muted { Unmute } else { Mute },
            ),
            (leaves && !direct && !note_to_self, Leave),
            (actions.can_delete_local || (leaves && direct), Delete),
            (actions.can_archive, Archive),
        ]);
        let menu = MENU_ORDER
            .into_iter()
            .filter(|action| leading.contains(action) || trailing.contains(action))
            .collect();
        Self {
            leading,
            trailing,
            menu,
        }
    }
}

#[cfg(test)]
mod tests {
    use marmot_app as app;

    use super::{ChatAction::*, *};
    use crate::chats::list::{PresentedChatRow, presented_row};

    /// A group the account is in, with MDK's `actions`; `change` sets more of the row.
    fn chat(
        actions: ChatListRowActions,
        change: impl FnOnce(&mut app::ChatListRow),
    ) -> (ChatListRowActions, ChatListRow) {
        let mut native = presented_row("11");
        change(&mut native.row);
        (actions, PresentedChatRow::from(native).row)
    }

    fn direct(
        actions: ChatListRowActions,
        change: impl FnOnce(&mut app::ChatListRow),
    ) -> (ChatListRowActions, ChatListRow) {
        chat(actions, |row| {
            row.conversation_kind = app::ChatConversationKind::Direct;
            change(row);
        })
    }

    fn offer((actions, row): &(ChatListRowActions, ChatListRow)) -> RowOffer {
        RowOffer::of(actions, row, false)
    }

    const NONE: ChatListRowActions = ChatListRowActions {
        can_mark_read: false,
        can_mark_unread: false,
        can_pin: false,
        can_unpin: false,
        can_mute: false,
        can_unmute: false,
        can_archive: false,
        can_restore: false,
        can_start_leave: false,
        can_delete_local: false,
    };

    /// A leave under way.
    fn leaving(row: &mut app::ChatListRow) {
        row.leave_requested_at_ms = Some(1);
    }

    #[test]
    fn they_are_what_mdk_offers_in_the_order_of_the_swipes() {
        let usual = ChatListRowActions {
            can_mark_unread: true,
            can_pin: true,
            can_mute: true,
            can_start_leave: true,
            can_archive: true,
            ..NONE
        };
        let usual = offer(&chat(usual, |_| {}));
        assert_eq!(usual.leading, [Unread, Pin]);
        assert_eq!(usual.trailing, [Mute, Leave, Archive]);
        assert_eq!(usual.menu, [Pin, Mute, Unread, Archive, Leave]);
        let put = ChatListRowActions {
            can_mark_read: true,
            can_unpin: true,
            can_unmute: true,
            can_restore: true,
            can_delete_local: true,
            ..NONE
        };
        let put = offer(&chat(put, |row| row.muted = true));
        assert_eq!(put.leading, [Read, Unpin]);
        assert_eq!(put.trailing, [Unarchive, Unmute, Delete]);
        let leaves = ChatListRowActions {
            can_start_leave: true,
            ..NONE
        };
        assert_eq!(offer(&chat(leaves, leaving)).trailing, []);
    }

    #[test]
    fn a_group_the_account_is_in_ends_with_leave_and_one_that_is_over_with_delete() {
        let member = ChatListRowActions {
            can_mute: true,
            can_start_leave: true,
            can_archive: true,
            ..NONE
        };
        let member = offer(&chat(member, |_| {}));
        assert_eq!(member.menu.last(), Some(&Leave));
        assert!(!member.menu.contains(&Delete));
        let over = ChatListRowActions {
            can_archive: true,
            can_delete_local: true,
            ..NONE
        };
        let left = offer(&chat(over, |row| {
            row.self_membership = app::SelfMembership::Left
        }));
        assert_eq!(left.menu, [Archive, Delete]);
    }

    #[test]
    fn a_chat_of_two_is_deleted_and_never_left_from_here() {
        let usual = ChatListRowActions {
            can_mute: true,
            can_start_leave: true,
            can_archive: true,
            ..NONE
        };
        let usual = offer(&direct(usual, |_| {}));
        assert_eq!(usual.trailing, [Mute, Delete, Archive]);
        assert_eq!(usual.menu.last(), Some(&Delete));
        assert!(!usual.menu.contains(&Leave));
        let left = ChatListRowActions {
            can_delete_local: true,
            ..NONE
        };
        assert_eq!(offer(&direct(left, |_| {})).menu, [Delete]);
        let invited = ChatListRowActions {
            can_archive: true,
            ..NONE
        };
        assert_eq!(offer(&direct(invited, |_| {})).menu, [Archive]);
        let leaves = ChatListRowActions {
            can_start_leave: true,
            ..NONE
        };
        assert_eq!(offer(&direct(leaves, leaving)).trailing, []);
    }

    #[test]
    fn the_note_to_self_is_not_left() {
        let usual = ChatListRowActions {
            can_mute: true,
            can_start_leave: true,
            can_archive: true,
            ..NONE
        };
        let (actions, row) = chat(usual, |_| {});
        assert_eq!(RowOffer::of(&actions, &row, true).trailing, [Mute, Archive]);
    }

    #[test]
    fn a_chat_with_unread_messages_offers_read_first() {
        let unread = ChatListRowActions {
            can_mark_read: true,
            can_pin: true,
            ..NONE
        };
        let unread = offer(&chat(unread, |row| row.unread_count = 2));
        assert_eq!(unread.leading.first(), Some(&Read));
        assert!(unread.menu.contains(&Read));
        let read = ChatListRowActions {
            can_mark_unread: true,
            ..NONE
        };
        assert_eq!(offer(&chat(read, |_| {})).leading, [Unread]);
    }

    #[test]
    fn a_mute_ends_an_hour_eight_hours_or_a_week_later_or_not_by_itself() {
        let now = 1_000;
        assert_eq!(MuteDuration::OneHour.until(now), Some(now + 3_600_000));
        assert_eq!(MuteDuration::EightHours.until(now), Some(now + 28_800_000));
        assert_eq!(MuteDuration::OneWeek.until(now), Some(now + 604_800_000));
        assert_eq!(MuteDuration::Indefinitely.until(now), None);
        let wire: MuteDuration =
            serde_json::from_value(serde_json::json!("eightHours")).expect("read");
        assert_eq!(wire, MuteDuration::EightHours);
    }

    #[test]
    fn they_go_on_the_wire_as_the_page_names_them() {
        let value = serde_json::to_value(RowOffer {
            leading: vec![Read, Unpin],
            trailing: vec![Unarchive],
            menu: vec![Delete],
        })
        .expect("serialise");
        assert_eq!(
            value,
            serde_json::json!({"leading": ["read", "unpin"], "trailing": ["unarchive"], "menu": ["delete"]})
        );
    }
}
