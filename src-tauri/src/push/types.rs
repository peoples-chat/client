// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/push.rs and notification.rs (settings),
// and whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (NotificationSettingsActionError)
//! What push puts on the wire.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use crate::{error::CommandError, ipc::redact, runtime::RuntimeError};

/// The push service a token is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PushPlatform {
    Apns,
    Fcm,
}

impl From<marmot_app::PushPlatform> for PushPlatform {
    fn from(value: marmot_app::PushPlatform) -> Self {
        match value {
            marmot_app::PushPlatform::Apns => Self::Apns,
            marmot_app::PushPlatform::Fcm => Self::Fcm,
        }
    }
}

impl From<PushPlatform> for marmot_app::PushPlatform {
    fn from(value: PushPlatform) -> Self {
        match value {
            PushPlatform::Apns => Self::Apns,
            PushPlatform::Fcm => Self::Fcm,
        }
    }
}

/// Whether the user lets the app notify.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationPermission {
    NotDetermined,
    Denied,
    Granted,
}

impl From<tauri_plugin_notify::Permission> for NotificationPermission {
    fn from(value: tauri_plugin_notify::Permission) -> Self {
        match value {
            tauri_plugin_notify::Permission::NotDetermined => Self::NotDetermined,
            tauri_plugin_notify::Permission::Denied => Self::Denied,
            tauri_plugin_notify::Permission::Granted => Self::Granted,
        }
    }
}

/// Why this build or device cannot use push. The first that is missing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PushUnavailable {
    /// A desktop system.
    Unsupported,
    /// The build names no push server.
    NotConfigured,
    GooglePlayServices,
    Firebase,
}

/// What the device has for push, whatever the account.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PushStatus {
    pub platform: PushPlatform,
    /// None when push can be used.
    pub unavailable: Option<PushUnavailable>,
    pub permission: NotificationPermission,
    /// The token itself stays in Rust.
    pub token_received: bool,
    /// The system was last asked for a token and gave none.
    pub token_failed: bool,
}

/// The push status changed: read it again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct PushStatusChanged {}

/// An account could not be registered for push, for the first time since it last worked. It is tried again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct PushRegistrationFailed {}

/// An account's choices about notifications.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettings {
    pub account_ref: String,
    pub account_id_hex: String,
    pub local_notifications_enabled: bool,
    pub native_push_enabled: bool,
}
redact!(NotificationSettings);

impl From<marmot_app::NotificationSettings> for NotificationSettings {
    fn from(value: marmot_app::NotificationSettings) -> Self {
        Self {
            account_ref: value.account_ref,
            account_id_hex: value.account_id_hex,
            local_notifications_enabled: value.local_notifications_enabled,
            native_push_enabled: value.native_push_enabled,
        }
    }
}

/// An account's registration on this device. Times are Unix milliseconds.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PushRegistration {
    pub account_ref: String,
    pub account_id_hex: String,
    pub platform: PushPlatform,
    pub token_fingerprint: String,
    pub server_pubkey_hex: String,
    pub relay_hint: Option<String>,
    #[specta(type = u32)]
    pub created_at_ms: i64,
    #[specta(type = u32)]
    pub updated_at_ms: i64,
    #[specta(type = Option<u32>)]
    pub last_shared_at_ms: Option<i64>,
}
redact!(PushRegistration);

impl From<marmot_app::PushRegistration> for PushRegistration {
    fn from(value: marmot_app::PushRegistration) -> Self {
        Self {
            account_ref: value.account_ref,
            account_id_hex: value.account_id_hex,
            platform: value.platform.into(),
            token_fingerprint: value.token_fingerprint,
            server_pubkey_hex: value.server_pubkey_hex,
            relay_hint: value.relay_hint,
            created_at_ms: value.created_at_ms,
            updated_at_ms: value.updated_at_ms,
            last_shared_at_ms: value.last_shared_at_ms,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PushErrorCode {
    PermissionDenied,
    /// The build names no push server.
    PushNotConfigured,
    /// The device has no push service.
    PushUnavailable,
    MissingPushToken,
    PushTokenTimedOut,
    PushTokenFailed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
pub struct PushFailure {
    pub code: PushErrorCode,
}

/// Why something about push failed. `Debug` shows codes only.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(untagged)]
pub enum PushError {
    Push(PushFailure),
    Runtime(RuntimeError),
    Command(CommandError),
}

#[cfg(any(test, feature = "push"))]
impl PushError {
    pub(super) fn is(&self, code: PushErrorCode) -> bool {
        matches!(self, Self::Push(failure) if failure.code == code)
    }
}

impl From<PushErrorCode> for PushError {
    fn from(code: PushErrorCode) -> Self {
        Self::Push(PushFailure { code })
    }
}

impl From<RuntimeError> for PushError {
    fn from(error: RuntimeError) -> Self {
        Self::Runtime(error)
    }
}

impl From<CommandError> for PushError {
    fn from(error: CommandError) -> Self {
        Self::Command(error)
    }
}

/// So that `?` works on MDK's errors. Not for every `Into<CommandError>`: `CommandError` is another crate's (pc-marmot),
/// and such an implementation would rule out the ones for the push plugin's error and the runtime's.
impl From<marmot_app::AppError> for PushError {
    fn from(error: marmot_app::AppError) -> Self {
        Self::Command(error.into())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn platforms_keep_both_choices() {
        for platform in [PushPlatform::Apns, PushPlatform::Fcm] {
            let native = marmot_app::PushPlatform::from(platform);
            assert_eq!(native.as_str(), json!(platform));
            assert_eq!(PushPlatform::from(native), platform);
        }
    }

    #[test]
    fn the_systems_permission_reaches_the_page_in_the_same_words() {
        use tauri_plugin_notify::Permission;
        for (system, wire) in [
            (Permission::NotDetermined, "notDetermined"),
            (Permission::Denied, "denied"),
            (Permission::Granted, "granted"),
        ] {
            let page = NotificationPermission::from(system);
            assert_eq!(json!(page), json!(wire));
            assert_eq!(json!(system), json!(wire));
        }
    }

    #[test]
    fn every_error_is_an_object_with_a_code() {
        for (error, wire) in [
            (
                PushErrorCode::PermissionDenied.into(),
                json!({ "code": "permissionDenied" }),
            ),
            (
                RuntimeError::new(crate::runtime::RuntimeErrorCode::RuntimeUnavailable).into(),
                json!({ "code": "runtimeUnavailable" }),
            ),
            (
                PushError::from(CommandError::RuntimeBusy),
                json!({ "code": "RuntimeBusy" }),
            ),
        ] {
            assert_eq!(serde_json::to_value(&error).expect("serialise"), wire);
        }
    }

    #[test]
    fn accounts_and_tokens_are_not_in_debug_output() {
        let settings = NotificationSettings {
            account_ref: "PRIVATE".into(),
            account_id_hex: "PRIVATE".into(),
            local_notifications_enabled: true,
            native_push_enabled: true,
        };
        assert!(!format!("{settings:?}").contains("PRIVATE"));
        let event = tauri_plugin_push::DeviceEvent::Token {
            token: "PRIVATE".into(),
        };
        assert!(!format!("{event:?}").contains("PRIVATE"));
    }
}
