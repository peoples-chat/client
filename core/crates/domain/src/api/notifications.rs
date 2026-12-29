// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings),
// and whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift, MutedChatMentionsStore.swift.
//! Notifications and push. See plugins/push/README.md and docs/notifications.md.

use marmot_app::MarmotAppRuntime;

use crate::{
    Core,
    error::CommandError,
    ids::group_id_from_hex,
    notify::{self},
    runtime::{OpenRuntime, RuntimeLease},
    scope::{ScopeAccount, SessionState},
};
pub use crate::{
    ipc::U64Text,
    notify::{
        ChatNotifyMode, NotificationPreferences,
        state::{ChatNotifyState, NotifyError},
    },
};

crate::api! { $ notifications as notifications_api;
    /// What notifies from one chat of the scope's account, and until when a mute holds.
    async fn chat_notify_mode(core, scope_id: U64Text, group_id_hex: String) -> Result<ChatNotifyState, NotifyError>;

    /// Every message, mentions only, or nothing (muted until unmuted). Ends a mute for a while.
    async fn set_chat_notify_mode(core, scope_id: U64Text, group_id_hex: String, mode: ChatNotifyMode)
        -> Result<ChatNotifyState, NotifyError>;

    /// The device's preview mode and whether mentions get through a mute. For every account.
    async fn notification_preferences(core) -> Result<NotificationPreferences, NotifyError>;

    async fn set_mentions_break_through_mute(core, enabled: bool) -> Result<NotificationPreferences, NotifyError>;

    /// "Notify me about calls" of the scope's account (board 1.8.8): whether the system rings its calls and tells of the
    /// missed ones. On until turned off. White Noise has no calls.
    async fn call_notifications(core, scope_id: U64Text) -> Result<bool, NotifyError>;

    /// Turns "Notify me about calls" on or off for the scope's account. Answers what is now stored. The app still rings.
    async fn set_call_notifications(core, scope_id: U64Text, enabled: bool) -> Result<bool, NotifyError>;
}

pub async fn chat_notify_mode(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<ChatNotifyState, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let group_id_hex = normalized_group(&group_id_hex)?;
    let lease = core.runtime().lease()?;
    blocking(lease, core.session(), scope_id, move |native, account| {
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

pub async fn set_chat_notify_mode(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    mode: ChatNotifyMode,
) -> Result<ChatNotifyState, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let group_id_hex = normalized_group(&group_id_hex)?;
    let lease = core.runtime().lease_for_user().await?;
    blocking(lease, core.session(), scope_id, move |native, account| {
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

pub async fn notification_preferences(core: &Core) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    off_thread(move || Ok(store.preferences())).await
}

pub async fn set_mentions_break_through_mute(
    core: &Core,
    enabled: bool,
) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    off_thread(move || {
        store
            .set_mentions_break_through_mute(enabled)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await
}

pub async fn call_notifications(core: &Core, scope_id: U64Text) -> Result<bool, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let account = core
        .session()
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    off_thread(move || Ok(store.snapshot().call_notifications(&account))).await
}

pub async fn set_call_notifications(
    core: &Core,
    scope_id: U64Text,
    enabled: bool,
) -> Result<bool, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let account = core
        .session()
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

pub async fn off_thread<T: Send + 'static>(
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
