// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (the routes that wait for the
// app, flushPendingRoutes), Core/NavigationState.swift (the visible chat) and Settings/NotificationSettingsView.swift
// (Open Settings)
//! The phone's local notifications as the page sees them: where a tap goes, and which chat is on screen. See
//! plugins/notify/README.md.

use pc_domain::notify::push::NotificationPermission;
use tauri::{AppHandle, State};
use tauri_plugin_notify::NotifyExt;

use crate::{
    notify::{NotificationFocus, NotificationRoute},
    plugins::notify::LocalNotifications,
    push::notify_permission,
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

/// Whether the system lets the app notify, as it says now, without asking. None on a desktop system, which asks by itself,
/// and when the system does not answer.
#[tauri::command]
#[specta::specta]
pub async fn notification_permission(app: AppHandle) -> Option<NotificationPermission> {
    let permission = app.notify().permission().await.ok()?;
    Some(notify_permission(permission).into())
}

/// Opens the system's notification settings of the app, where a refusal is taken back. False on a desktop system, and
/// when the system refuses.
#[tauri::command]
#[specta::specta]
pub async fn open_notification_settings(app: AppHandle) -> bool {
    app.notify().open_settings().await.unwrap_or(false)
}

area_commands!($ local_notifications [
    take_notification_routes,
    set_notification_focus,
    notification_permission,
    open_notification_settings,
]);
