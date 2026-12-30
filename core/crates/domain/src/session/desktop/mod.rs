// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/tray.c and app/sdlrl/sdlrl.odin (the tray while a choice wants it,
// closing to it), whitenoise-mac/whitenoise-mac/Session/NotificationResponseRouter.swift (one held click)
//! A computer's own integration: what the badge counts, what the menus offer, the user's choices and where they are
//! kept, launch at login, how a saved file gets to the disk, and what the tray, the menu bar and the badge show. The
//! system itself is behind the port `DesktopShell` (`ports/desktop.rs`); a phone's core has none, and only keeps the
//! state here. Which notifications a computer shows is `notify::desktop`. See docs/desktop.md.

pub mod attention;
pub mod badge;
pub mod download;
pub mod launch_at_login;
pub mod menu;
pub mod preferences;
pub mod save;

use std::sync::{
    Mutex, MutexGuard, PoisonError,
    atomic::{AtomicBool, AtomicU64, Ordering},
};

pub use pc_rules::links;
use serde::{Deserialize, Serialize};
use specta::Type;

use self::{
    menu::{DesktopLabels, MenuCommand, MenuState},
    preferences::{DesktopPreferences, DesktopPreferencesStore, StoredDesktopPreferences},
};
use crate::{
    Core,
    ipc::redact,
    notify::{NotificationRoute, calls::Rings, desktop::Deliveries},
    ports::desktop::{DesktopShell, Tray},
};

/// The user chose an item of the menu bar.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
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
pub struct Desktop {
    pub(crate) deliveries: Mutex<Deliveries>,
    /// Whether the window has the focus: the chat on screen is quiet only then.
    pub(crate) app_active: AtomicBool,
    /// The calls that ring, each told once while the window is not in front.
    pub(crate) rings: Mutex<Rings>,
    /// The click that waits for the page: it can come before the page listens. A newer one replaces it.
    opened: Mutex<Option<NotificationRoute>>,
    pub(crate) preferences: Mutex<StoredDesktopPreferences>,
    pub(crate) labels: Mutex<DesktopLabels>,
    pub(crate) menu_state: Mutex<MenuState>,
    /// The active account's unread messages, for the tray's tooltip.
    pub(crate) unread: AtomicU64,
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Desktop {
    /// Keeps the click for the page.
    pub(crate) fn put_opened(&self, route: NotificationRoute) {
        *lock(&self.opened) = Some(route);
    }

    pub(crate) fn take_opened(&self) -> Option<NotificationRoute> {
        lock(&self.opened).take()
    }

    /// Close to tray: closing the window hides it, but only while the tray is there to bring it back. Else the app
    /// ends.
    pub fn hides_on_close(&self, tray_is_there: bool) -> bool {
        tray_is_there && lock(&self.preferences).close_to_tray
    }

    /// Start minimized to tray: only when the tray is there to bring the window back.
    pub fn starts_hidden(&self, tray_is_there: bool) -> bool {
        tray_is_there && lock(&self.preferences).start_in_tray
    }
}

/// The computer's shell is there: the user's choices are read, and the tray and the menu bar are drawn. Nothing on a
/// phone.
pub fn open(core: &Core) {
    let Some(shell) = core.desktop_shell() else {
        return;
    };
    *lock(&core.desktop().preferences) = store(core).map(|store| store.read()).unwrap_or_default();
    draw_tray(core, shell);
    draw_menu_bar(core, shell);
}

fn store(core: &Core) -> Option<DesktopPreferencesStore> {
    core.runtime()
        .host()
        .app_data()
        .map(DesktopPreferencesStore::in_folder)
}

/// The tray is there while either of its choices is on, with the page's words.
pub(crate) fn draw_tray(core: &Core, shell: &dyn DesktopShell) {
    let desktop = core.desktop();
    let wanted = lock(&desktop.preferences).wants_tray();
    let tray = wanted.then(|| {
        let labels = lock(&desktop.labels).clone();
        Tray {
            tooltip: tooltip(desktop, shell, &labels),
            show: labels.show,
            quit: labels.quit,
        }
    });
    shell.tray(tray);
}

fn tooltip(desktop: &Desktop, shell: &dyn DesktopShell, labels: &DesktopLabels) -> String {
    badge::tray_tooltip(
        &shell.app_name(),
        &labels.tray_unread,
        desktop.unread.load(Ordering::SeqCst),
    )
}

/// The active account's unread messages changed: the tray says so, while it is there.
pub(crate) fn unread_changed(core: &Core, shell: &dyn DesktopShell, unread: u64) {
    let desktop = core.desktop();
    if desktop.unread.swap(unread, Ordering::SeqCst) != unread {
        let labels = lock(&desktop.labels).clone();
        shell.tray_tooltip(tooltip(desktop, shell, &labels));
    }
}

pub(crate) fn draw_menu_bar(core: &Core, shell: &dyn DesktopShell) {
    let desktop = core.desktop();
    let labels = lock(&desktop.labels).clone();
    let state = *lock(&desktop.menu_state);
    shell.menu_bar(&labels, state);
}

/// The choices as the settings show them.
pub(crate) fn shown_preferences(core: &Core, shell: &dyn DesktopShell) -> DesktopPreferences {
    let stored = lock(&core.desktop().preferences).clone();
    stored.shown(shell.downloads().as_deref())
}

/// Changes the choices, keeps them, and applies them. Nothing changes when they cannot be written.
pub(crate) fn apply_preferences(
    core: &Core,
    shell: &dyn DesktopShell,
    change: impl FnOnce(&mut StoredDesktopPreferences),
) -> Result<DesktopPreferences, DesktopError> {
    let unwritable = DesktopError::new(DesktopErrorCode::PreferencesUnwritable);
    let stored = store(core)
        .ok_or(unwritable)?
        .change(change)
        .map_err(|_| unwritable)?;
    *lock(&core.desktop().preferences) = stored.clone();
    draw_tray(core, shell);
    Ok(stored.shown(shell.downloads().as_deref()))
}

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
    fn a_window_hides_in_the_tray_only_while_the_tray_is_there() {
        let desktop = Desktop::default();
        assert!(!desktop.hides_on_close(true) && !desktop.starts_hidden(true));
        *lock(&desktop.preferences) = StoredDesktopPreferences {
            close_to_tray: true,
            start_in_tray: true,
            ..StoredDesktopPreferences::default()
        };
        assert!(desktop.hides_on_close(true) && desktop.starts_hidden(true));
        assert!(!desktop.hides_on_close(false) && !desktop.starts_hidden(false));
    }
}
