// SPDX-License-Identifier: AGPL-3.0-only
//! The computer's own integration: notifications and where a click on one goes, the unread badge, the tray, the menu bar
//! of a Mac, one running app that takes over links and second launches, launch at login, and the folder downloads go
//! to. See docs/desktop.md. On a phone only the state is there, and the commands answer `unsupported`.

pub mod badge;
pub mod launch_at_login;
pub mod links;
pub mod menu;
pub mod notifications;
pub mod owner;
pub mod preferences;
pub mod save;
#[cfg(desktop)]
mod shell;

use std::sync::{
    Mutex, MutexGuard, PoisonError,
    atomic::{AtomicBool, AtomicU64, AtomicUsize},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Runtime};
use tauri_specta::Event;

use self::{
    menu::{DesktopLabels, MenuCommand, MenuState},
    notifications::Deliveries,
    preferences::StoredDesktopPreferences,
};
use crate::{
    ipc::redact,
    notify::{NotificationPresentation, NotificationRoute},
};

/// Which computer the app runs on. None on a phone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DesktopSystem {
    Macos,
    Windows,
    Linux,
}

pub fn system() -> Option<DesktopSystem> {
    if cfg!(target_os = "macos") {
        Some(DesktopSystem::Macos)
    } else if cfg!(windows) {
        Some(DesktopSystem::Windows)
    } else if cfg!(any(target_os = "ios", target_os = "android")) {
        None
    } else {
        Some(DesktopSystem::Linux)
    }
}

/// A notification is due: the page words it in the user's language and gives it back with `showDesktopNotification`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationDue {
    pub presentation: NotificationPresentation,
}
redact!(DesktopNotificationDue);

/// The user clicked a notification. `takeOpenedNotification` has where it goes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationOpened {}

/// The user chose an item of the menu bar.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MenuCommandChosen {
    pub command: MenuCommand,
}

/// Why a desktop command failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DesktopErrorCode {
    /// Not on a phone.
    Unsupported,
    /// The choice could not be written. Nothing changed.
    PreferencesUnwritable,
    /// The attachment is not there any more, or cannot be read.
    AttachmentUnreadable,
    /// The file could not be written where it was to go.
    SaveFailed,
    /// The system did not show the notification.
    NotificationFailed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct DesktopError {
    pub code: DesktopErrorCode,
}

impl DesktopError {
    pub const fn new(code: DesktopErrorCode) -> Self {
        Self { code }
    }
}

/// What became of a save.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SaveOutcome {
    /// Under this name, in the folder or the place chosen.
    Saved { file_name: String },
    /// The user closed the panel.
    Cancelled,
}
redact!(SaveOutcome);

/// The area's state. Its locks are held for moments only.
#[derive(Default)]
#[cfg_attr(mobile, allow(dead_code))] // On a phone only the click and the focus are used.
pub struct Desktop {
    pub(crate) deliveries: Mutex<Deliveries>,
    /// Whether the window has the focus: the chat on screen is quiet only then.
    pub(crate) app_active: AtomicBool,
    /// The click that waits for the page: it can come before the page listens. A newer one replaces it.
    pub(crate) opened: Mutex<Option<NotificationRoute>>,
    pub(crate) preferences: Mutex<StoredDesktopPreferences>,
    pub(crate) labels: Mutex<DesktopLabels>,
    pub(crate) menu_state: Mutex<MenuState>,
    /// Whether the tray's icon is there: closing the window hides it only then.
    pub(crate) tray_ready: AtomicBool,
    /// The active account's unread messages, for the tray's tooltip.
    pub(crate) unread: AtomicU64,
    /// Threads waiting for a click on a notification.
    pub(crate) waiting: AtomicUsize,
    /// Linux replaces a notification by the number the server gave it.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    pub(crate) server_ids: Mutex<std::collections::HashMap<String, u32>>,
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Desktop {
    /// Keeps the click for the page.
    #[cfg_attr(mobile, allow(dead_code))]
    pub(crate) fn put_opened(&self, route: NotificationRoute) {
        *lock(&self.opened) = Some(route);
    }

    pub(crate) fn take_opened(&self) -> Option<NotificationRoute> {
        lock(&self.opened).take()
    }
}

/// The plugins of a computer. Before anything else: a second launch must not get as far as opening the runtime.
pub(crate) fn plugins<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(desktop)]
    let builder = shell::plugins(builder);
    builder
}

/// Starts what the computer shows. On a phone the commands only need the state.
pub(crate) fn launch(app: &AppHandle) {
    app.manage(Desktop::default());
    #[cfg(desktop)]
    {
        shell::launch(app);
        // A contact within radio range is told to the page, which shows it as a notification (#1046). Only a computer
        // can pair a radio.
        crate::launch::radio_contacts(app);
    }
}

/// A Mac's Dock icon was clicked: the hidden window comes back.
#[cfg(target_os = "macos")]
pub(crate) fn reopen(app: &AppHandle) {
    shell::show_main(app);
}

#[cfg(desktop)]
pub(crate) use shell::{
    apply_labels, apply_menu_state, apply_preferences, choose_attachments, choose_file,
    choose_folder, downloads, launch_at_login_service, missed_call, radio_text, save_attachment,
    show_notification,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_waits_until_it_is_taken_and_a_newer_one_replaces_it() {
        let desktop = Desktop::default();
        assert_eq!(desktop.take_opened(), None);
        let route = |group: &str| NotificationRoute {
            account_ref: "me".into(),
            group_id_hex: group.into(),
            notification_key: "key".into(),
            message_id_hex: None,
        };
        desktop.put_opened(route("aa"));
        desktop.put_opened(route("bb"));
        assert_eq!(desktop.take_opened(), Some(route("bb")));
        assert_eq!(desktop.take_opened(), None);
    }

    #[test]
    fn the_system_is_known_on_a_computer() {
        assert!(system().is_some());
    }
}
