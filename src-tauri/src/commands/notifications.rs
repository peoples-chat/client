// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings),
// and whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift, MutedChatMentionsStore.swift.
//! Notifications and push. See plugins/push/README.md and docs/notifications.md.

use crate::{
    notify::{self, NotificationPreviewMode},
    plugins::notify::LocalNotifications,
    push::{AppPush, NotificationSettings, PushError, PushRegistration, PushStatus},
    runtime::AppRuntime,
};
pub use pc_domain::api::notifications::*;
use tauri::State;

/// An account's choices about notifications.
#[tauri::command]
#[specta::specta]
pub async fn notification_settings(
    account_ref: String,
    push: State<'_, AppPush>,
) -> Result<NotificationSettings, PushError> {
    push.settings(&account_ref).await
}

/// Turning them on first asks the user to allow notifications.
#[tauri::command]
#[specta::specta]
pub async fn set_local_notifications_enabled(
    account_ref: String,
    enabled: bool,
    app: tauri::AppHandle,
    push: State<'_, AppPush>,
) -> Result<NotificationSettings, PushError> {
    let settings = push.set_local(&account_ref, enabled).await?;
    if !enabled {
        crate::plugins::background::local_notifications_turned_off(&app).await;
    }
    Ok(settings)
}

/// A new account's question (docs/notifications.md, "Asking to notify"): asks the user to allow notifications, on phones,
/// and turns the account's on when they do, off when they do not; with push, through the push plugin, and push too. The
/// page asks once, after the account's first invite is shared or its first message sent. Best effort, so never an error.
#[tauri::command]
#[specta::specta]
pub async fn ask_to_notify(account_ref: String, push: State<'_, AppPush>) -> Result<(), PushError> {
    push.enable_by_default(&account_ref).await;
    Ok(())
}

/// What the device has for push, whatever the account.
#[tauri::command]
#[specta::specta]
pub async fn push_status(push: State<'_, AppPush>) -> Result<PushStatus, PushError> {
    push.status().await
}

/// Turns push on or off for an account. Turning it on first asks the user to allow notifications.
#[tauri::command]
#[specta::specta]
pub async fn set_native_push_enabled(
    account_ref: String,
    enabled: bool,
    push: State<'_, AppPush>,
) -> Result<NotificationSettings, PushError> {
    push.set_native(&account_ref, enabled).await
}

/// An account's registration on this device, if it has one.
#[tauri::command]
#[specta::specta]
pub async fn push_registration(
    account_ref: String,
    push: State<'_, AppPush>,
) -> Result<Option<PushRegistration>, PushError> {
    push.registration(&account_ref).await
}

/// Registers an account now, with the token the device has.
#[tauri::command]
#[specta::specta]
pub async fn sync_push_registration(
    account_ref: String,
    push: State<'_, AppPush>,
) -> Result<PushRegistration, PushError> {
    push.sync_now(&account_ref).await
}

/// Asks the user to allow notifications, and the system for a token. `pushStatusChanged` says when it is there.
#[tauri::command]
#[specta::specta]
pub async fn request_push_token(push: State<'_, AppPush>) -> Result<(), PushError> {
    push.request_token().await
}

/// Forgets the token and waits for a new one, ten seconds at most.
#[tauri::command]
#[specta::specta]
pub async fn refresh_push_token(push: State<'_, AppPush>) -> Result<(), PushError> {
    push.refresh_token().await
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
    notification_settings,
    set_local_notifications_enabled,
    ask_to_notify,
    push_status,
    set_native_push_enabled,
    push_registration,
    sync_push_registration,
    request_push_token,
    refresh_push_token,
]);

#[cfg(test)]
#[path = "../notify/command_tests.rs"]
mod command_tests;
