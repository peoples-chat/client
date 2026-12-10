// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings),
// and whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift, MutedChatMentionsStore.swift.
//! Notifications and push. See plugins/push/README.md and docs/notifications.md.

use marmot_app::MarmotAppRuntime;
use tauri::State;

use crate::{
    error::CommandError,
    ids::group_id_from_hex,
    ipc::U64Text,
    notify::{
        self, ChatNotifyMode, NotificationPreferences, NotificationPreviewMode,
        state::{ChatNotifyState, NotifyError},
    },
    plugins::notify::LocalNotifications,
    push::{AppPush, NotificationSettings, PushError, PushRegistration, PushStatus},
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{ScopeAccount, SessionState},
};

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

/// What notifies from one chat of the scope's account, and until when a mute holds.
#[tauri::command]
#[specta::specta]
pub async fn chat_notify_mode(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatNotifyState, NotifyError> {
    let store = notify::state::store(&runtime)?;
    let group_id_hex = normalized_group(&group_id_hex)?;
    let lease = runtime.lease()?;
    blocking(lease, &session, scope_id, move |native, account| {
        Ok(notify::state::read_state(
            &store,
            native,
            &account.account_ref,
            &account.account_id_hex,
            &group_id_hex,
        )
        .map_err(CommandError::from)?)
    })
    .await
}

/// Every message, mentions only, or nothing (muted until unmuted). Ends a mute for a while.
#[tauri::command]
#[specta::specta]
pub async fn set_chat_notify_mode(
    scope_id: U64Text,
    group_id_hex: String,
    mode: ChatNotifyMode,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatNotifyState, NotifyError> {
    let store = notify::state::store(&runtime)?;
    let group_id_hex = normalized_group(&group_id_hex)?;
    let lease = runtime.lease_for_user().await?;
    blocking(lease, &session, scope_id, move |native, account| {
        notify::state::write_mode(
            &store,
            native,
            &account.account_ref,
            &account.account_id_hex,
            &group_id_hex,
            mode,
        )
    })
    .await
}

/// The device's preview mode and whether mentions get through a mute. For every account.
#[tauri::command]
#[specta::specta]
pub async fn notification_preferences(
    runtime: State<'_, AppRuntime>,
) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(&runtime)?;
    off_thread(move || Ok(store.preferences())).await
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

#[tauri::command]
#[specta::specta]
pub async fn set_mentions_break_through_mute(
    enabled: bool,
    runtime: State<'_, AppRuntime>,
) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(&runtime)?;
    off_thread(move || {
        store
            .set_mentions_break_through_mute(enabled)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await
}

/// "Notify me about calls" of the scope's account (board 1.8.8): whether the system rings its calls and tells of the
/// missed ones. On until turned off. White Noise has no calls.
#[tauri::command]
#[specta::specta]
pub async fn call_notifications(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, NotifyError> {
    let store = notify::state::store(&runtime)?;
    let account = session
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    off_thread(move || Ok(store.snapshot().call_notifications(&account))).await
}

/// Turns "Notify me about calls" on or off for the scope's account. Answers what is now stored. The app still rings.
#[tauri::command]
#[specta::specta]
pub async fn set_call_notifications(
    scope_id: U64Text,
    enabled: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, NotifyError> {
    let store = notify::state::store(&runtime)?;
    let account = session
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    off_thread(move || {
        store
            .set_call_notifications(&account, enabled)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await
}

fn normalized_group(group_id_hex: &str) -> Result<String, CommandError> {
    Ok(hex::encode(group_id_from_hex(group_id_hex)?.as_slice()))
}

async fn off_thread<T: Send + 'static>(
    call: impl FnOnce() -> Result<T, NotifyError> + Send + 'static,
) -> Result<T, NotifyError> {
    tokio::task::spawn_blocking(call)
        .await
        .map_err(|_| NotifyError::UNWRITABLE)?
}

/// MDK's storage and the file are read on a blocking thread, for the scope's account.
async fn blocking<T: Send + 'static>(
    lease: RuntimeLease<OpenRuntime>,
    session: &SessionState,
    scope_id: U64Text,
    call: impl FnOnce(&MarmotAppRuntime, &ScopeAccount) -> Result<T, NotifyError> + Send + 'static,
) -> Result<T, NotifyError> {
    let scope = session.scope(scope_id.into())?;
    let native = lease.runtime.clone();
    let account = scope.account().clone();
    let answer = tokio::task::spawn_blocking(move || call(&native, &account))
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a notification call stopped".to_owned(),
        })?;
    drop(lease);
    answer
}

#[cfg(test)]
#[path = "../notify/command_tests.rs"]
mod command_tests;

area_commands!($ notifications [
    chat_notify_mode,
    set_chat_notify_mode,
    notification_preferences,
    set_notification_preview_mode,
    set_mentions_break_through_mute,
    call_notifications,
    set_call_notifications,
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
