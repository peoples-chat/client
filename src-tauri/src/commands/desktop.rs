// SPDX-License-Identifier: AGPL-3.0-only
//! The computer's integration: see docs/desktop.md. On a phone every command answers `unsupported`, or nothing.

#[cfg(desktop)]
use tauri::Manager;
use tauri::{AppHandle, State};

use crate::desktop::{
    Desktop, DesktopError, DesktopErrorCode, DesktopSystem, SaveOutcome,
    launch_at_login::LaunchAtLoginState,
    menu::{DesktopLabels, MenuState},
    notifications::{ShownNotification, VisibleChat},
    preferences::DesktopPreferences,
};
#[cfg(desktop)]
use crate::desktop::{
    apply_labels, apply_menu_state, apply_preferences, choose_folder, launch_at_login_service,
    lock, save_attachment as save, show_notification,
};
use crate::notify::NotificationRoute;

#[cfg_attr(desktop, allow(dead_code))]
const UNSUPPORTED: DesktopError = DesktopError::new(DesktopErrorCode::Unsupported);

/// Which computer this is; none on a phone.
#[tauri::command]
#[specta::specta]
pub fn desktop_system() -> Option<DesktopSystem> {
    crate::desktop::system()
}

/// The chat the user has open, or none. A notification of it is not shown while the window has the focus.
#[tauri::command]
#[specta::specta]
pub fn set_desktop_notification_focus(visible: Option<VisibleChat>, desktop: State<'_, Desktop>) {
    crate::desktop::lock(&desktop.deliveries).set_visible(visible);
}

/// Shows a notification that `desktopNotificationDue` brought, in the page's words.
#[tauri::command]
#[specta::specta]
pub async fn show_desktop_notification(
    notification: ShownNotification,
    app: AppHandle,
) -> Result<(), DesktopError> {
    #[cfg(desktop)]
    return show_notification(&app, notification);
    #[cfg(not(desktop))]
    {
        let _ = (notification, app);
        Err(UNSUPPORTED)
    }
}

/// Where the last click on a notification goes, once.
#[tauri::command]
#[specta::specta]
pub fn take_opened_notification(desktop: State<'_, Desktop>) -> Option<NotificationRoute> {
    desktop.take_opened()
}

/// The words of the menus and the tray, in the user's language.
#[tauri::command]
#[specta::specta]
pub fn set_desktop_labels(labels: DesktopLabels, app: AppHandle, desktop: State<'_, Desktop>) {
    *crate::desktop::lock(&desktop.labels) = labels;
    #[cfg(desktop)]
    apply_labels(&app);
    let _ = app;
}

/// What the page has on screen, which decides what the menu bar offers.
#[tauri::command]
#[specta::specta]
pub fn set_menu_state(state: MenuState, app: AppHandle, desktop: State<'_, Desktop>) {
    let changed = {
        let mut current = crate::desktop::lock(&desktop.menu_state);
        let changed = *current != state;
        *current = state;
        changed
    };
    #[cfg(desktop)]
    if changed {
        apply_menu_state(&app);
    }
    let _ = (app, changed);
}

/// The computer's choices.
#[tauri::command]
#[specta::specta]
pub fn desktop_preferences(
    app: AppHandle,
    desktop: State<'_, Desktop>,
) -> Result<DesktopPreferences, DesktopError> {
    #[cfg(desktop)]
    return Ok(lock(&desktop.preferences).shown(crate::desktop::downloads(&app).as_deref()));
    #[cfg(not(desktop))]
    {
        let _ = (app, desktop);
        Err(UNSUPPORTED)
    }
}

/// Close to tray: closing the window hides it while the tray is there.
#[tauri::command]
#[specta::specta]
pub fn set_close_to_tray(
    enabled: bool,
    app: AppHandle,
) -> Result<DesktopPreferences, DesktopError> {
    #[cfg(desktop)]
    return apply_preferences(&app, |stored| stored.close_to_tray = enabled);
    #[cfg(not(desktop))]
    {
        let _ = (enabled, app);
        Err(UNSUPPORTED)
    }
}

/// Start minimized to tray: from the next launch.
#[tauri::command]
#[specta::specta]
pub fn set_start_in_tray(
    enabled: bool,
    app: AppHandle,
) -> Result<DesktopPreferences, DesktopError> {
    #[cfg(desktop)]
    return apply_preferences(&app, |stored| stored.start_in_tray = enabled);
    #[cfg(not(desktop))]
    {
        let _ = (enabled, app);
        Err(UNSUPPORTED)
    }
}

/// Whether every download asks where it goes. Off at first.
#[tauri::command]
#[specta::specta]
pub fn set_always_ask_where_to_save(
    enabled: bool,
    app: AppHandle,
) -> Result<DesktopPreferences, DesktopError> {
    #[cfg(desktop)]
    return apply_preferences(&app, |stored| stored.always_ask_where_to_save = enabled);
    #[cfg(not(desktop))]
    {
        let _ = (enabled, app);
        Err(UNSUPPORTED)
    }
}

/// Asks for the folder downloads go to. Cancelled, nothing changes.
#[tauri::command]
#[specta::specta]
pub async fn choose_save_folder(
    title: String,
    app: AppHandle,
) -> Result<DesktopPreferences, DesktopError> {
    #[cfg(desktop)]
    {
        let current = lock(&app.state::<Desktop>().preferences).clone();
        let open_in = current
            .save_folder
            .clone()
            .or_else(|| crate::desktop::downloads(&app));
        return match choose_folder(&app, title, open_in).await {
            Some(folder) => apply_preferences(&app, |stored| stored.save_folder = Some(folder)),
            None => Ok(current.shown(crate::desktop::downloads(&app).as_deref())),
        };
    }
    #[cfg(not(desktop))]
    {
        let _ = (title, app);
        Err(UNSUPPORTED)
    }
}

/// Saves an attachment from its `attachment:` address. `folderTitle` is the panel's title when a folder has to be chosen.
#[tauri::command]
#[specta::specta]
pub async fn save_attachment(
    url: String,
    file_name: String,
    media_type: String,
    folder_title: String,
    app: AppHandle,
) -> Result<SaveOutcome, DesktopError> {
    #[cfg(desktop)]
    return save(&app, url, file_name, media_type, folder_title).await;
    #[cfg(not(desktop))]
    {
        let _ = (url, file_name, media_type, folder_title, app);
        Err(UNSUPPORTED)
    }
}

/// Whether the app starts when the user logs in.
#[tauri::command]
#[specta::specta]
pub fn launch_at_login(app: AppHandle) -> Result<LaunchAtLoginState, DesktopError> {
    #[cfg(desktop)]
    return Ok(crate::desktop::launch_at_login::state(
        &launch_at_login_service(&app),
    ));
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err(UNSUPPORTED)
    }
}

#[tauri::command]
#[specta::specta]
pub fn set_launch_at_login(
    enabled: bool,
    app: AppHandle,
) -> Result<LaunchAtLoginState, DesktopError> {
    #[cfg(desktop)]
    return Ok(crate::desktop::launch_at_login::set_enabled(
        &launch_at_login_service(&app),
        enabled,
    ));
    #[cfg(not(desktop))]
    {
        let _ = (enabled, app);
        Err(UNSUPPORTED)
    }
}

area_commands!($ desktop [
    desktop_system,
    set_desktop_notification_focus,
    show_desktop_notification,
    take_opened_notification,
    set_desktop_labels,
    set_menu_state,
    desktop_preferences,
    set_close_to_tray,
    set_start_in_tray,
    set_always_ask_where_to_save,
    choose_save_folder,
    save_attachment,
    launch_at_login,
    set_launch_at_login,
]);
