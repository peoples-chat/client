// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings),
// and whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift, MutedChatMentionsStore.swift.
//! Notifications and push. See plugins/push/README.md and docs/notifications.md.

pub use pc_domain::api::notifications::*;

pc_domain::notifications_api!(table_commands $);

#[cfg(test)]
#[path = "../notify/command_tests.rs"]
mod command_tests;
