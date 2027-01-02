// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift (ChatItem.canUseComposer),
// Features/Forwarding/MessageForwardSheet.swift (the chats offered) and whitenoise-ios/whitenoise-ios/Conversation/
// ConversationViewModel.swift (forwardDestinations)
//! The chats a forward can go to.

use std::collections::HashSet;

use crate::{
    chats::list::{ChatConversationKind, GroupLifecycleState, PresentedChatRow},
    ipc::SelfMembership,
};

/// A chat where the user can write: not an invitation, nor an archived chat, one that was left or is ending, nor a chat
/// of two with a person in `blocked` (their keys in lowercase).
pub fn is_destination(chat: &PresentedChatRow, blocked: &HashSet<String>) -> bool {
    let row = &chat.row;
    if row.archived
        || row.pending_confirmation
        || row.self_membership != SelfMembership::Member
        || row.leave_request_pending
        || row.disbanding
        || matches!(
            row.lifecycle_state,
            GroupLifecycleState::Disbanded
                | GroupLifecycleState::Unrecoverable
                | GroupLifecycleState::Reinitialized
        )
    {
        return false;
    }
    let peer = chat.presentation.peer_id.as_deref().map(str::to_lowercase);
    !(row.conversation_kind == ChatConversationKind::Direct
        && peer.is_some_and(|peer| blocked.contains(&peer)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chats::list::presented_row;

    fn chat() -> PresentedChatRow {
        presented_row("aa").into()
    }

    #[test]
    fn a_chat_where_the_user_can_write_is_one() {
        assert!(is_destination(&chat(), &HashSet::new()));
        let unwritable: [fn(&mut PresentedChatRow); 8] = [
            |chat| chat.row.archived = true,
            |chat| chat.row.pending_confirmation = true,
            |chat| chat.row.self_membership = SelfMembership::Left,
            |chat| chat.row.leave_request_pending = true,
            |chat| chat.row.disbanding = true,
            |chat| chat.row.lifecycle_state = GroupLifecycleState::Disbanded,
            |chat| chat.row.lifecycle_state = GroupLifecycleState::Unrecoverable,
            |chat| chat.row.lifecycle_state = GroupLifecycleState::Reinitialized,
        ];
        for change in unwritable {
            let mut chat = chat();
            change(&mut chat);
            assert!(!is_destination(&chat, &HashSet::new()));
        }
    }

    #[test]
    fn a_chat_of_two_with_a_blocked_person_is_not_and_only_that() {
        let blocked = HashSet::from(["ab".to_owned()]);
        let mut chat = chat();
        chat.presentation.peer_id = Some("AB".to_owned());
        assert!(is_destination(&chat, &blocked), "a group is one");
        chat.row.conversation_kind = ChatConversationKind::Direct;
        assert!(!is_destination(&chat, &blocked));
        chat.presentation.peer_id = Some("cd".to_owned());
        assert!(is_destination(&chat, &blocked));
    }
}
