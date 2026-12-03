// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NotificationDeliveryController.kt
// (setBackgroundConnectionEnabled)
//! The background connection on Android. See plugins/background/README.md.

use tauri::{AppHandle, State};

use crate::{
    plugins::background::{
        AccountNotifications, BackgroundConnection, BackgroundError, PluginDevice,
        delivery::{self, Device},
    },
    push::AppPush,
};

/// The device's background connection. Unavailable everywhere but on Android.
#[tauri::command]
#[specta::specta]
pub async fn background_connection(
    app: AppHandle,
) -> Result<BackgroundConnection, BackgroundError> {
    PluginDevice(app).status().await
}

/// Turns it on or off for the device. Turning it on needs the active account, whose local notifications it turns on,
/// and the permission to notify, which it does not ask for.
#[tauri::command]
#[specta::specta]
pub async fn set_background_connection_enabled(
    account_ref: Option<String>,
    enabled: bool,
    app: AppHandle,
    push: State<'_, AppPush>,
) -> Result<BackgroundConnection, BackgroundError> {
    delivery::set_enabled(
        &PluginDevice(app),
        &AccountNotifications(push.inner()),
        account_ref.as_deref(),
        enabled,
    )
    .await
}

area_commands!($ background [background_connection, set_background_connection_enabled]);
