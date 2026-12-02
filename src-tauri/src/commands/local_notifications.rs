// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (the routes that wait for the
// app, flushPendingRoutes) and Core/NavigationState.swift (the visible chat)
//! The phone's local notifications as the page sees them: where a tap goes, and which chat is on screen. See
//! plugins/notify/README.md.

use tauri::State;

use crate::{
    notify::{NotificationFocus, NotificationRoute},
    plugins::notify::LocalNotifications,
};

/// The chats of the notifications the user opened since the last call, oldest first. Empty on a desktop system.
#[tauri::command]
#[specta::specta]
pub fn take_notification_routes(
    notifications: State<'_, LocalNotifications>,
) -> Vec<NotificationRoute> {
    notifications.take_routes()
}

/// Which chat is on screen, and whether the app is: a notification of that chat is not shown, and one that waits to be
/// is taken away.
#[tauri::command]
#[specta::specta]
pub fn set_notification_focus(
    focus: NotificationFocus,
    notifications: State<'_, LocalNotifications>,
) {
    notifications.set_focus(focus);
}

area_commands!($ local_notifications [
    take_notification_routes,
    set_notification_focus,
]);
