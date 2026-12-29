// SPDX-License-Identifier: AGPL-3.0-only
//! The push plugin as the core's push device: what the feature `push` adds to the app.

use pc_domain::{
    notify::push::{PushError, PushErrorCode},
    ports::{
        PushDevice,
        push::{DeviceEvent, DeviceStatus, Permission, Unavailable},
    },
};
use tauri::Wry;
use tauri_plugin_push::Push;

#[cfg_attr(not(feature = "push"), allow(dead_code))] // Tests only compile it.
pub(super) struct PluginDevice(pub(super) Push<Wry>);

/// The plugin's errors can quote the token, and say no more than that push is not there.
fn no_push(_: tauri_plugin_push::Error) -> PushError {
    PushErrorCode::PushUnavailable.into()
}

#[async_trait::async_trait]
impl PushDevice for PluginDevice {
    async fn status(&self) -> Result<DeviceStatus, PushError> {
        self.0.status().await.map(status).map_err(no_push)
    }

    async fn request_permission(&self) -> Result<bool, PushError> {
        self.0.request_permission().await.map_err(no_push)
    }

    async fn register(&self) -> Result<(), PushError> {
        self.0.register().await.map_err(no_push)
    }

    async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError> {
        self.0.set_auto_init(enabled).await.map_err(no_push)
    }
}

fn status(status: tauri_plugin_push::DeviceStatus) -> DeviceStatus {
    DeviceStatus {
        permission: match status.permission {
            tauri_plugin_push::Permission::NotDetermined => Permission::NotDetermined,
            tauri_plugin_push::Permission::Denied => Permission::Denied,
            tauri_plugin_push::Permission::Granted => Permission::Granted,
        },
        unavailable: status.unavailable.map(|unavailable| match unavailable {
            tauri_plugin_push::Unavailable::Unsupported => Unavailable::Unsupported,
            tauri_plugin_push::Unavailable::GooglePlayServices => Unavailable::GooglePlayServices,
            tauri_plugin_push::Unavailable::Firebase => Unavailable::Firebase,
        }),
    }
}

/// What the system said without being asked, as the core's.
#[cfg_attr(not(feature = "push"), allow(dead_code))] // Tests only compile it.
pub(super) fn event(event: tauri_plugin_push::DeviceEvent) -> DeviceEvent {
    match event {
        tauri_plugin_push::DeviceEvent::Token { token } => DeviceEvent::Token { token },
        tauri_plugin_push::DeviceEvent::TokenFailed => DeviceEvent::TokenFailed,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_native_sides_status_is_told_to_the_core_as_it_is() {
        for (wire, permission) in [
            ("notDetermined", Permission::NotDetermined),
            ("denied", Permission::Denied),
            ("granted", Permission::Granted),
        ] {
            let told: tauri_plugin_push::DeviceStatus =
                serde_json::from_value(json!({ "permission": wire, "unavailable": null }))
                    .expect("a status");
            let told = status(told);
            assert_eq!((told.permission, told.unavailable), (permission, None));
        }
        for (wire, unavailable) in [
            ("unsupported", Unavailable::Unsupported),
            ("googlePlayServices", Unavailable::GooglePlayServices),
            ("firebase", Unavailable::Firebase),
        ] {
            let told: tauri_plugin_push::DeviceStatus =
                serde_json::from_value(json!({ "permission": "granted", "unavailable": wire }))
                    .expect("a status");
            assert_eq!(status(told).unavailable, Some(unavailable));
        }
    }

    #[test]
    fn a_token_and_its_failure_reach_the_core() {
        let token: tauri_plugin_push::DeviceEvent =
            serde_json::from_value(json!({ "type": "token", "token": "abc" })).expect("a token");
        let token = event(token);
        assert!(matches!(token, DeviceEvent::Token { token } if token == "abc"));
        let failed: tauri_plugin_push::DeviceEvent =
            serde_json::from_value(json!({ "type": "tokenFailed" })).expect("a failure");
        assert!(matches!(event(failed), DeviceEvent::TokenFailed));
    }

    #[test]
    fn an_error_of_the_plugin_says_only_that_push_is_not_there() {
        for error in [
            tauri_plugin_push::Error::Unsupported,
            tauri_plugin_push::Error::Native,
        ] {
            assert_eq!(
                serde_json::to_value(no_push(error)).expect("serialise"),
                json!({ "code": "pushUnavailable" })
            );
        }
    }
}
