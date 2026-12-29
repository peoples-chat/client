// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings),
// and whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift, MutedChatMentionsStore.swift.
//! Notifications and push. See plugins/push/README.md and docs/notifications.md.

use crate::{
    notify::{self, NotificationPreviewMode},
    plugins::notify::LocalNotifications,
    runtime::AppRuntime,
};
use pc_domain::Core;
pub use pc_domain::api::notifications::*;
use tauri::State;

/// Turning them on first asks the user to allow notifications.
#[tauri::command]
#[specta::specta]
pub async fn set_local_notifications_enabled(
    account_ref: String,
    enabled: bool,
    app: tauri::AppHandle,
    core: State<'_, Core>,
) -> Result<NotificationSettings, PushError> {
    let settings = core.push().set_local(&account_ref, enabled).await?;
    if !enabled {
        crate::plugins::background::local_notifications_turned_off(&app).await;
    }
    Ok(settings)
}

#[tauri::command]
#[specta::specta]
pub async fn set_notification_preview_mode(
    mode: NotificationPreviewMode,
    runtime: State<'_, AppRuntime>,
    notifications: State<'_, LocalNotifications>,
) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(&runtime)?;
    let saved = off_thread(move || {
        store
            .set_preview_mode(mode)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await?;
    // What waits was worded in the mode left behind (White Noise: `cancelForegroundBatches` after `setPreviewMode`).
    notifications.preview_changed();
    Ok(saved)
}

pc_domain::notifications_api!(table_commands $ [
    table chat_notify_mode,
    table set_chat_notify_mode,
    table notification_preferences,
    set_notification_preview_mode,
    table set_mentions_break_through_mute,
    table call_notifications,
    table set_call_notifications,
    table notification_settings,
    set_local_notifications_enabled,
    table ask_to_notify,
    table push_status,
    table set_native_push_enabled,
    table push_registration,
    table sync_push_registration,
    table request_push_token,
    table refresh_push_token,
]);

#[cfg(test)]
#[path = "../notify/command_tests.rs"]
mod command_tests;
