// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings)
//! Notifications and push. See plugins/push/README.md.

use tauri::State;

use crate::push::{AppPush, NotificationSettings, PushError, PushRegistration, PushStatus};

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
    push: State<'_, AppPush>,
) -> Result<NotificationSettings, PushError> {
    push.set_local(&account_ref, enabled).await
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

area_commands!($ notifications [
    notification_settings,
    set_local_notifications_enabled,
    push_status,
    set_native_push_enabled,
    push_registration,
    sync_push_registration,
    request_push_token,
    refresh_push_token,
]);
