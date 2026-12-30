// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ChatMuteStore.swift (setNotifyMode, notifyMode) over MDK's
// mute, as whitenoise-mac and whitenoise-android keep it.
//! What the commands do: a chat's mode is MDK's mute plus this device's "mentions only".

use marmot_app::{AppError, MarmotAppRuntime};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    mode::ChatNotifyMode,
    preferences::{MdkMute, PreferencesStore, effective_mode},
};
use crate::{
    chats::list::EpochMs, error::CommandError, runtime::AppRuntime, subscriptions::OpenError,
};

/// One chat's mode, as its settings show it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatNotifyState {
    /// What notifies now.
    pub mode: ChatNotifyMode,
    /// While muted for a while: until when. After that the chat is back to `afterMute`.
    pub muted_until_ms: Option<EpochMs>,
    /// The mode the chat has when no mute holds: `all` or `mentionsOnly`.
    pub after_mute: ChatNotifyMode,
}

/// Why the device's notification choices were not saved.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PreferencesErrorCode {
    /// The file could not be written. Nothing changed.
    PreferencesUnwritable,
    /// The app has no folder to keep them in.
    PreferencesUnavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
pub struct PreferencesFailure {
    pub code: PreferencesErrorCode,
}

/// What a notification-choice command fails with. Carries no path or text of the file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(untagged)]
pub enum NotifyError {
    Preferences(PreferencesFailure),
    Open(OpenError),
}

impl NotifyError {
    pub const UNWRITABLE: Self = Self::Preferences(PreferencesFailure {
        code: PreferencesErrorCode::PreferencesUnwritable,
    });
    pub const UNAVAILABLE: Self = Self::Preferences(PreferencesFailure {
        code: PreferencesErrorCode::PreferencesUnavailable,
    });
}

impl<E: Into<OpenError>> From<E> for NotifyError {
    fn from(error: E) -> Self {
        Self::Open(error.into())
    }
}

/// The device's choices, in the folder the runtime opens. Without one (no data directory) `preferencesUnavailable`.
pub fn store(runtime: &AppRuntime) -> Result<PreferencesStore, NotifyError> {
    runtime
        .host()
        .app_data()
        .map(PreferencesStore::in_folder)
        .ok_or(NotifyError::UNAVAILABLE)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

/// A chat's state from MDK's mute and the file. Runs on a blocking thread: both read storage.
pub fn read_state(
    store: &PreferencesStore,
    runtime: &MarmotAppRuntime,
    account_ref: &str,
    account_id_hex: &str,
    group_id_hex: &str,
) -> Result<ChatNotifyState, AppError> {
    let settings = runtime.chat_notification_settings(account_ref, group_id_hex)?;
    let mute = MdkMute {
        muted: settings.muted,
        muted_until_ms: settings.muted_until_ms,
    };
    let snapshot = store.snapshot();
    let now = now_ms();
    Ok(ChatNotifyState {
        mode: effective_mode(&snapshot, account_id_hex, group_id_hex, mute, now),
        muted_until_ms: mute
            .is_active(now)
            .then_some(settings.muted_until_ms.map(EpochMs))
            .flatten(),
        after_mute: match snapshot.stored_mode(account_id_hex, group_id_hex) {
            ChatNotifyMode::MentionsOnly => ChatNotifyMode::MentionsOnly,
            _ => ChatNotifyMode::All,
        },
    })
}

/// `nothing` mutes in MDK until the chat is unmuted; `all` and `mentionsOnly` end any mute and are kept in the file.
pub fn write_mode(
    store: &PreferencesStore,
    runtime: &MarmotAppRuntime,
    account_ref: &str,
    account_id_hex: &str,
    group_id_hex: &str,
    mode: ChatNotifyMode,
) -> Result<ChatNotifyState, NotifyError> {
    store
        .set_chat_mode(account_id_hex, group_id_hex, mode)
        .map_err(|_| NotifyError::UNWRITABLE)?;
    match mode {
        ChatNotifyMode::Nothing => runtime.set_chat_muted(account_ref, group_id_hex, None),
        ChatNotifyMode::All | ChatNotifyMode::MentionsOnly => {
            runtime.clear_chat_muted(account_ref, group_id_hex)
        }
    }
    .map_err(CommandError::from)?;
    Ok(
        read_state(store, runtime, account_ref, account_id_hex, group_id_hex)
            .map_err(CommandError::from)?,
    )
}
