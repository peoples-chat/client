// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ChatMuteStore.swift (ChatNotifyMode),
// NotificationPreviewMode.swift, NotificationPreviewStore.swift and MutedChatMentionsStore.swift (defaults).
//! The choices the user makes about notifications: per chat, and for the device.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Which messages of one chat notify. The names are stored: do not rename them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatNotifyMode {
    /// Every message.
    #[default]
    All,
    /// Only messages that mention the account.
    MentionsOnly,
    /// None. A muted chat reads as this, whether it is muted for a while or until it is unmuted.
    Nothing,
}

/// How much of a message a notification may show. The names are stored: do not rename them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationPreviewMode {
    /// The sender (or the group) and the text.
    SenderAndMessage,
    /// Who it is from, never what it says.
    SenderOnly,
    /// Neither: the same text as a notification the app had nothing to show for.
    Generic,
}

impl NotificationPreviewMode {
    /// What a device that never chose gets: nothing is shown until the user asks for more.
    pub const DEFAULT: Self = Self::Generic;

    pub fn reveals_sender_identity(self) -> bool {
        self != Self::Generic
    }

    pub fn reveals_message_content(self) -> bool {
        self == Self::SenderAndMessage
    }
}

impl Default for NotificationPreviewMode {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// Whether a mention still notifies from a muted chat, on a device that never chose.
pub const MENTIONS_BREAK_THROUGH_MUTE_DEFAULT: bool = true;

/// What it reads as when the device's choices cannot be read. Mutes fail safe (every chat reads as muted), so mentions
/// must not get through either.
pub const MENTIONS_BREAK_THROUGH_MUTE_UNREADABLE: bool = false;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_sender_and_message_reveals_the_text_and_only_generic_hides_the_sender() {
        use NotificationPreviewMode::*;
        assert!(SenderAndMessage.reveals_message_content());
        assert!(!SenderOnly.reveals_message_content());
        assert!(!Generic.reveals_message_content());
        assert!(SenderAndMessage.reveals_sender_identity());
        assert!(SenderOnly.reveals_sender_identity());
        assert!(!Generic.reveals_sender_identity());
    }

    #[test]
    fn a_device_that_never_chose_shows_nothing_and_lets_mentions_through_a_mute() {
        assert_eq!(
            NotificationPreviewMode::default(),
            NotificationPreviewMode::Generic
        );
        assert_eq!(ChatNotifyMode::default(), ChatNotifyMode::All);
        const { assert!(MENTIONS_BREAK_THROUGH_MUTE_DEFAULT) };
        const { assert!(!MENTIONS_BREAK_THROUGH_MUTE_UNREADABLE) };
    }

    #[test]
    fn the_stored_names_stay_as_white_noise_stores_them() {
        let names = |value: serde_json::Value| value.as_str().unwrap().to_owned();
        assert_eq!(
            names(serde_json::to_value(ChatNotifyMode::MentionsOnly).unwrap()),
            "mentionsOnly"
        );
        assert_eq!(
            names(serde_json::to_value(NotificationPreviewMode::SenderAndMessage).unwrap()),
            "senderAndMessage"
        );
    }
}
