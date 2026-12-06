// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift (what the system answers) and
// whitenoise-android's ui/ChatLinkRoute.kt (accountsHoldingChat)
//! The phone's system: authentication, screen privacy, the camera's permission, opened links. See
//! plugins/phone/README.md.

use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, State};
use tauri_plugin_phone::{
    Appearance, Biometry, CameraAccess, Error, LockCapability, PhoneExt, ScreenPrivacy, ThemeChoice,
};

use crate::{
    error::CommandError, ids::group_id_from_hex, plugins::phone::OpenedLink, runtime::AppRuntime,
    subscriptions::OpenError,
};

/// A phone's system.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PhoneSystem {
    Ios,
    Android,
}

/// The phone's system; none on a computer, which has no scanner and locks with its own prompt.
#[tauri::command]
#[specta::specta]
pub fn phone_system() -> Option<PhoneSystem> {
    if cfg!(target_os = "ios") {
        Some(PhoneSystem::Ios)
    } else if cfg!(target_os = "android") {
        Some(PhoneSystem::Android)
    } else {
        None
    }
}

/// Whether the device can authenticate its owner; none when the phone did not say. A computer asks its own system:
/// Touch ID or the password on a Mac, Windows Hello on Windows; Linux cannot (src/desktop/owner.rs).
#[tauri::command]
#[specta::specta]
pub async fn lock_capability(app: AppHandle) -> Option<LockCapability> {
    if cfg!(desktop) {
        return Some(crate::desktop::owner::capability().await);
    }
    capability(app.phone().capability().await)
}

fn capability(answer: Result<LockCapability, Error>) -> Option<LockCapability> {
    match answer {
        Ok(capability) => Some(capability),
        Err(Error::Unsupported) => Some(LockCapability {
            available: false,
            biometry: Biometry::None,
        }),
        Err(Error::Native) => None,
    }
}

/// Asks the owner to prove who they are, with the system's own prompt. False when they did not.
#[tauri::command]
#[specta::specta]
pub async fn authenticate_owner(reason: String, app: AppHandle) -> bool {
    if cfg!(desktop) {
        return crate::desktop::owner::authenticate(reason).await;
    }
    app.phone().authenticate(reason).await.unwrap_or(false)
}

/// What is to be kept from sight from now on. False when the system was not told.
#[tauri::command]
#[specta::specta]
pub async fn set_screen_privacy(privacy: ScreenPrivacy, app: AppHandle) -> bool {
    app.phone().set_privacy(privacy).await.is_ok()
}

/// The page shows what it may show since the change that `cover` names, so the app's cover can go.
#[tauri::command]
#[specta::specta]
pub async fn release_cover(cover: u32, app: AppHandle) {
    let _ = app.phone().release_cover(cover).await;
}

/// The app's theme reaches what the system draws: the window's title bar on a computer; the status bar, the keyboard
/// and the privacy cover on a phone. False when the system was not told.
#[tauri::command]
#[specta::specta]
pub async fn set_appearance(appearance: Appearance, app: AppHandle) -> bool {
    #[cfg(desktop)]
    {
        set_window_theme(&app, appearance.theme)
    }
    #[cfg(mobile)]
    {
        app.phone().set_appearance(appearance).await.is_ok()
    }
}

/// False without the window.
#[cfg_attr(mobile, allow(dead_code))]
fn set_window_theme<R: tauri::Runtime>(app: &AppHandle<R>, theme: ThemeChoice) -> bool {
    use tauri::Manager;
    app.get_webview_window("main")
        .is_some_and(|window| window.set_theme(window_theme(theme)).is_ok())
}

/// None follows the system.
#[cfg_attr(mobile, allow(dead_code))]
fn window_theme(theme: ThemeChoice) -> Option<tauri::Theme> {
    match theme {
        ThemeChoice::System => None,
        ThemeChoice::Light => Some(tauri::Theme::Light),
        ThemeChoice::Dark => Some(tauri::Theme::Dark),
    }
}

/// Whether the app may use the camera, as far as the system says before it is used.
#[tauri::command]
#[specta::specta]
pub async fn camera_access(app: AppHandle) -> CameraAccess {
    let answer = app.phone().camera_access().await;
    answer.unwrap_or(CameraAccess::NotDetermined)
}

/// Opens the system's settings of the app. False when that failed.
#[tauri::command]
#[specta::specta]
pub async fn open_app_settings(app: AppHandle) -> bool {
    app.phone().open_settings().await.unwrap_or(false)
}

/// The link the system opened the app with, once. `linkOpened` says there is one.
#[tauri::command]
#[specta::specta]
pub fn take_opened_link(link: State<'_, OpenedLink>) -> Option<String> {
    link.take()
}

/// The signed-in accounts that have a chat, by the names commands take.
#[tauri::command]
#[specta::specta]
pub async fn accounts_holding_chat(
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
) -> Result<Vec<String>, OpenError> {
    let group_id_hex = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let lease = runtime.lease_for_user().await?;
    let accounts = lease.runtime.accounts().clone();
    let managed = tokio::task::spawn_blocking(move || accounts.managed_accounts())
        .await
        .map_err(|_| CommandError::Runtime {
            details: "reading the accounts stopped".to_owned(),
        })??;
    let mut holders = Vec::new();
    for account in managed {
        if account.signed_out || account.unlinked {
            continue;
        }
        let row = lease
            .runtime
            .presented_chat_list_row(&account.label, &group_id_hex)
            .await?;
        if row.is_some() {
            holders.push(account.label);
        }
    }
    Ok(holders)
}

area_commands!($ phone [
    phone_system,
    lock_capability,
    authenticate_owner,
    set_screen_privacy,
    release_cover,
    set_appearance,
    camera_access,
    open_app_settings,
    take_opened_link,
    accounts_holding_chat,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../plugins/phone_tests.rs"]
mod tests;
