// SPDX-License-Identifier: AGPL-3.0-only
//! Push as this app gives it to the core: with the feature `push` the push plugin is the core's push device, without
//! it the notify plugin asks the system's question. The flow is the core's (`pc_domain::notify::push`): see
//! docs/push.md and plugins/push/README.md. Tests compile both.

#[cfg(any(test, feature = "push"))]
mod device;
/// Android's only: on iOS the notification extension gets the push.
#[cfg(any(test, all(feature = "push", target_os = "android")))]
pub(crate) mod wake;

use std::sync::Arc;

use pc_domain::{
    CoreBuilder,
    notify::push::{PushError, PushPlatform, PushServerConfig},
    ports::{PermissionAsker, push::Permission},
};
use tauri::{AppHandle, Wry};

use crate::error::CommandError;
use tauri_plugin_notify::Notify;

const PLATFORM: PushPlatform = if cfg!(target_os = "android") {
    PushPlatform::Fcm
} else {
    PushPlatform::Apns
};

/// The push server this build registers with, from what it was compiled with (`scripts/build.ts`). None in a build
/// that names none, or whose key is not one.
fn server_of_build() -> Option<PushServerConfig> {
    PushServerConfig::from_raw(
        option_env!("PC_PUSH_SERVER_PUBKEY_HEX"),
        option_env!("PC_PUSH_RELAY_HINT"),
    )
}

/// The relay of the push server this build registers with; none in a build without push or without a server.
pub fn server_relay_of_build() -> Option<String> {
    if cfg!(feature = "push") {
        server_of_build().map(|server| server.relay_hint)
    } else {
        None
    }
}

/// Gives the core what this build has for push: the plugin and the build's server with the feature `push`, and
/// without it the system's question, which the notify plugin asks. The plugins have to be there.
pub(crate) fn of_build(app: &AppHandle, core: CoreBuilder) -> CoreBuilder {
    let core = core.push_platform(PLATFORM);
    #[cfg(feature = "push")]
    {
        use tauri_plugin_push::PushExt;
        core.push_device(
            Arc::new(device::PluginDevice(app.push())),
            server_of_build(),
        )
    }
    #[cfg(not(feature = "push"))]
    {
        use tauri_plugin_notify::NotifyExt;
        core.permission_asker(Arc::new(PluginAsker(app.notify())))
    }
}

/// Tells the core what the system says without being asked: a token, or that there is none. On phones, which alone
/// have a push service. The core has to be there.
#[cfg(feature = "push")]
pub(crate) fn launch(app: &AppHandle) {
    use tauri::Manager;
    use tauri_plugin_push::PushExt;

    if !cfg!(mobile) {
        return;
    }
    let core = app.state::<pc_domain::Core>().inner().clone();
    let plugin = app.push();
    tauri::async_runtime::spawn(async move {
        // Events come on the plugin's threads, which are not in the Tokio runtime.
        let runtime = tokio::runtime::Handle::current();
        let on_event = move |event: tauri_plugin_push::DeviceEvent| {
            let _inside = runtime.enter();
            core.push_device_event(device::event(event));
        };
        let _ = plugin.listen(on_event).await;
    });
}

/// The notify plugin as the system's question.
#[cfg_attr(feature = "push", allow(dead_code))] // Tests only compile it.
struct PluginAsker(Notify<Wry>);

/// None on a desktop system, which asks by itself when the desktop integration first notifies.
#[cfg_attr(feature = "push", allow(dead_code))]
fn answered(
    answer: Result<tauri_plugin_notify::Permission, tauri_plugin_notify::Error>,
) -> Result<Option<Permission>, PushError> {
    match answer {
        Ok(permission) => Ok(Some(notify_permission(permission))),
        Err(tauri_plugin_notify::Error::Unsupported) => Ok(None),
        Err(tauri_plugin_notify::Error::Native) => Err(CommandError::Runtime {
            details: "the system did not answer about notifications".to_owned(),
        }
        .into()),
    }
}

#[async_trait::async_trait]
impl PermissionAsker for PluginAsker {
    async fn permission(&self) -> Result<Option<Permission>, PushError> {
        answered(self.0.permission().await)
    }

    async fn request(&self) -> Result<Option<Permission>, PushError> {
        answered(self.0.request_permission().await)
    }
}

/// The notify plugin's permission as the core's. The plugins' types are theirs and the core's are the core's: each
/// case is named, here and in `device`, so that a new one in either does not compile until it has a place in the other.
pub(crate) fn notify_permission(permission: tauri_plugin_notify::Permission) -> Permission {
    match permission {
        tauri_plugin_notify::Permission::NotDetermined => Permission::NotDetermined,
        tauri_plugin_notify::Permission::Denied => Permission::Denied,
        tauri_plugin_notify::Permission::Granted => Permission::Granted,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tauri_plugin_notify::PermissionAnswer;

    use super::*;

    #[test]
    fn the_native_side_answers_the_permission_in_these_words_and_the_core_gets_the_same() {
        for (wire, permission) in [
            ("notDetermined", Permission::NotDetermined),
            ("denied", Permission::Denied),
            ("granted", Permission::Granted),
        ] {
            let answer: PermissionAnswer =
                serde_json::from_value(json!({ "permission": wire })).expect("an answer");
            assert_eq!(notify_permission(answer.permission), permission);
            assert_eq!(answered(Ok(answer.permission)), Ok(Some(permission)));
        }
        let unknown = json!({ "permission": "maybe" });
        assert!(serde_json::from_value::<PermissionAnswer>(unknown).is_err());
    }

    #[test]
    fn a_system_that_cannot_be_asked_is_not_one_that_refused() {
        let unsupported = Err(tauri_plugin_notify::Error::Unsupported);
        assert_eq!(answered(unsupported), Ok(None));
        let failed = answered(Err(tauri_plugin_notify::Error::Native)).expect_err("no answer");
        assert!(matches!(
            failed,
            PushError::Command(CommandError::Runtime { .. })
        ));
    }
}
