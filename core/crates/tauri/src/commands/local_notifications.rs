// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (the routes that wait for the
// app, flushPendingRoutes), Core/NavigationState.swift (the visible chat) and Settings/NotificationSettingsView.swift
// (Open Settings)
//! The phone's local notifications as the page sees them: where a tap goes, and which chat is on screen. See
//! plugins/notify/README.md.

pub use pc_domain::api::local_notifications::*;

pc_domain::local_notifications_api!(table_commands $);
