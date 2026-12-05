// SPDX-License-Identifier: AGPL-3.0-only
//! Notifications for the tests of this folder, as MDK makes them.

use marmot_app::{
    NotificationTrafficClass, NotificationTrigger, NotificationUpdate, NotificationUser,
};

pub const ALICE: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
pub const ME: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

/// A message from Alice in a group "Climbers" of the account "me".
pub fn update(group: &str, message: &str, timestamp_ms: i64) -> NotificationUpdate {
    NotificationUpdate {
        notification_key: format!("key-{group}-{message}"),
        conversation_key: format!("conv-{group}"),
        trigger: NotificationTrigger::NewMessage,
        traffic_class: NotificationTrafficClass::Standard,
        account_ref: "me".to_owned(),
        account_id_hex: ME.to_owned(),
        group_id_hex: group.to_owned(),
        group_name: Some("Climbers".to_owned()),
        is_dm: false,
        is_mention: false,
        message_id_hex: Some(message.to_owned()),
        sender: NotificationUser {
            account_id_hex: ALICE.to_owned(),
            display_name: Some("Alice".to_owned()),
            picture_url: Some("https://example.com/alice.png".to_owned()),
        },
        receiver: NotificationUser {
            account_id_hex: ME.to_owned(),
            display_name: None,
            picture_url: None,
        },
        preview_text: Some("see you at the wall".to_owned()),
        sticker: None,
        reaction_emoji: None,
        reacted_to_preview: None,
        timestamp_ms,
        is_from_self: false,
    }
}

pub fn no_nickname(_: &str, _: &str) -> Option<String> {
    None
}
