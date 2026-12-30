// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. The notification itself is White Noise's for a message of a direct chat
// (whitenoise-ios/Shared/LocalNotificationProjection.swift, through `make_presentation`); this adds where it comes from.
//! A text that came over the radio (#1047) is told as MDK's messages are: the same gates (the account's switch, an
//! archived or muted chat, the chat on screen), the same preview mode and the same two-second batch, with "· by radio"
//! after its title. Its relay copy has the same message id (docs/radio.md, "The overlay"), and is not told again.

use std::collections::{HashSet, VecDeque};

use serde_json::{Value, json};

use marmot_app::{
    NotificationTrafficClass, NotificationTrigger, NotificationUpdate, NotificationUser,
};

use super::{
    desktop::DesktopNotificationDue,
    mode::NotificationPreviewMode,
    projection::NotificationPresentation,
    sanitize::{PersonName, person_name},
    text::NotificationText,
};
use crate::radio::ReceivedText;

/// How many radio messages are remembered as told, so that their relay copies are not told again. A relay copy comes
/// once a relay is back: minutes or hours later, after a few dozen radio texts at most (36 seconds of airtime an hour).
pub const RADIO_NOTIFIED_LIMIT: usize = 512;

/// The receiving account, as a notification names it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Receiver {
    pub account_ref: String,
    pub account_id_hex: String,
}

/// The notification of a radio text, as MDK would make it for the same message of a direct chat. `sender_name` is the
/// name this device knows for the sender, if any.
pub fn radio_update(
    receiver: &Receiver,
    received: &ReceivedText,
    sender_name: Option<String>,
) -> NotificationUpdate {
    notification(json!({
        // Empty: the identifier is then made of the account, the chat and the message (`notification_identifier`).
        "notification_key": "",
        "conversation_key": "",
        "trigger": NotificationTrigger::NewMessage,
        "traffic_class": NotificationTrafficClass::Standard,
        "account_ref": receiver.account_ref,
        "account_id_hex": receiver.account_id_hex,
        "group_id_hex": received.chat_id,
        "group_name": None::<String>,
        "is_dm": true,
        // A text with mentions never goes by radio (docs/radio.md).
        "is_mention": false,
        "message_id_hex": Some(&received.message_id),
        "sender": NotificationUser {
            account_id_hex: received.sender.clone(),
            display_name: sender_name,
            picture_url: None,
        },
        "receiver": NotificationUser {
            account_id_hex: receiver.account_id_hex.clone(),
            display_name: None,
            picture_url: None,
        },
        "preview_text": Some(&received.text),
        "sticker": None::<String>,
        "reaction_emoji": None::<String>,
        "reacted_to_preview": None::<String>,
        "timestamp_ms": i64::from(received.sent_at) * 1_000,
        "is_from_self": false,
    }))
}

/// A notification made here. From MDK v0.22.0 one field is MDK's own (`delivery_key`, which only its subscriptions read
/// and its serde form leaves out), so it is built from that form. Every other field must be named: one missing fails.
pub fn notification(fields: Value) -> NotificationUpdate {
    serde_json::from_value(fields).expect("every field of MDK's NotificationUpdate")
}

/// The radio mark on a notification's title. Not in the generic preview mode: that one must not tell anything a wake
/// with nothing would not.
pub fn mark_by_radio(
    mut presentation: NotificationPresentation,
    preview_mode: NotificationPreviewMode,
) -> NotificationPresentation {
    if preview_mode.reveals_sender_identity() {
        presentation.title = NotificationText::ByRadio {
            text: Box::new(presentation.title),
        };
    }
    presentation
}

/// The id of the notice that a contact came within radio range. Shown again for the same contact, it replaces the one
/// before.
pub fn in_range_identifier(account_id_hex: &str, contact_id_hex: &str) -> String {
    format!(
        "radio-in-range:{}:{}",
        account_id_hex.to_ascii_lowercase(),
        contact_id_hex.to_ascii_lowercase()
    )
}

/// The notice that `contact_id_hex` came within radio range of the account (#1046). `known_name` is what the account
/// knows them by on this device; a contact without a name, or whose name is a key, is "A contact".
pub fn in_range_notice(
    account_id_hex: &str,
    contact_id_hex: &str,
    known_name: Option<&str>,
) -> DesktopNotificationDue {
    let name = match person_name(contact_id_hex, known_name) {
        PersonName::Name(name) => Some(name),
        PersonName::Npub(_) | PersonName::Someone => None,
    };
    DesktopNotificationDue {
        identifier: in_range_identifier(account_id_hex, contact_id_hex),
        title: NotificationText::ContactInRange { name },
        body: NotificationText::SendByRadio,
    }
}

/// The radio messages told already, by account and message id, the newest [`RADIO_NOTIFIED_LIMIT`].
#[derive(Default)]
pub struct RadioNotified {
    told: HashSet<(String, String)>,
    order: VecDeque<(String, String)>,
}

impl RadioNotified {
    fn key(account_ref: &str, message_id_hex: &str) -> (String, String) {
        (account_ref.to_owned(), message_id_hex.to_ascii_lowercase())
    }

    /// Remembers a radio message as told. False when it was already.
    pub fn remember(&mut self, account_ref: &str, message_id_hex: &str) -> bool {
        let key = Self::key(account_ref, message_id_hex);
        if !self.told.insert(key.clone()) {
            return false;
        }
        self.order.push_back(key);
        while self.order.len() > RADIO_NOTIFIED_LIMIT {
            if let Some(oldest) = self.order.pop_front() {
                self.told.remove(&oldest);
            }
        }
        true
    }

    /// Whether MDK's `update` is the relay copy of a radio message told already.
    pub fn is_relay_copy(&self, update: &NotificationUpdate) -> bool {
        update.trigger == NotificationTrigger::NewMessage
            && update
                .message_id_hex
                .as_deref()
                .is_some_and(|message| self.told.contains(&Self::key(&update.account_ref, message)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::{
        fixtures::{ALICE, ME},
        projection::make_presentation,
    };

    fn received() -> ReceivedText {
        ReceivedText {
            chat_id: "chat".into(),
            sender: ALICE.into(),
            message_id: "AB01".into(),
            text: "at the hut".into(),
            sent_at: 1_700_000_000,
            key_number: 1,
            counter: 7,
        }
    }

    fn me() -> Receiver {
        Receiver {
            account_ref: "me".into(),
            account_id_hex: ME.into(),
        }
    }

    #[test]
    fn a_radio_text_is_a_direct_message_with_its_id_sender_text_and_time() {
        let update = radio_update(&me(), &received(), Some("Alice".into()));
        assert_eq!(update.trigger, NotificationTrigger::NewMessage);
        assert!(update.is_dm && !update.is_mention && !update.is_from_self);
        assert_eq!(update.group_id_hex, "chat");
        assert_eq!(update.message_id_hex.as_deref(), Some("AB01"));
        assert_eq!(update.sender.account_id_hex, ALICE);
        assert_eq!(update.sender.display_name.as_deref(), Some("Alice"));
        assert_eq!(update.preview_text.as_deref(), Some("at the hut"));
        assert_eq!(update.timestamp_ms, 1_700_000_000_000);
        assert_eq!(update.account_ref, "me");
        assert_eq!(update.account_id_hex, ME);
    }

    #[test]
    fn the_title_says_by_radio_unless_the_preview_is_generic() {
        let update = radio_update(&me(), &received(), Some("Alice".into()));
        for (mode, title, body) in [
            (
                NotificationPreviewMode::SenderAndMessage,
                "Alice · by radio",
                "at the hut",
            ),
            (
                NotificationPreviewMode::SenderOnly,
                "Alice · by radio",
                "New encrypted message",
            ),
            (
                NotificationPreviewMode::Generic,
                "peoples.chat",
                "New encrypted message",
            ),
        ] {
            let presentation = make_presentation(&update, &|_, _| None, mode).unwrap();
            let marked = mark_by_radio(presentation, mode);
            assert_eq!(marked.title.english(), title, "{mode:?}");
            assert_eq!(marked.body.english(), body, "{mode:?}");
        }
    }

    #[test]
    fn a_relay_copy_is_known_by_account_and_message_id_in_any_case() {
        let mut notified = RadioNotified::default();
        assert!(notified.remember("me", "AB01"));
        assert!(!notified.remember("me", "ab01"));
        let mut copy = crate::notify::fixtures::update("chat", "ab01", 1);
        assert!(notified.is_relay_copy(&copy));
        copy.account_ref = "other".into();
        assert!(!notified.is_relay_copy(&copy));
        let other = crate::notify::fixtures::update("chat", "cd02", 1);
        assert!(!notified.is_relay_copy(&other));
    }

    #[test]
    fn only_the_newest_are_remembered() {
        let mut notified = RadioNotified::default();
        for n in 0..=RADIO_NOTIFIED_LIMIT {
            notified.remember("me", &format!("{n:x}"));
        }
        assert!(!notified.is_relay_copy(&crate::notify::fixtures::update("g", "0", 1)));
        assert!(notified.is_relay_copy(&crate::notify::fixtures::update("g", "1", 1)));
    }
}
