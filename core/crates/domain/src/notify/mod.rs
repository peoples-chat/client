// SPDX-License-Identifier: AGPL-3.0-only
//! Notifications: what one becomes, which are shown, how a wake's are bounded, and the device's choices. A
//! computer's are followed and shown from here (`desktop_follow`), through the port `DesktopShell`; a phone's from
//! `local`, through the port `Notifier`. See docs/notifications.md.

pub mod actions;
pub mod background;
pub mod batch;
pub mod calls;
pub mod desktop;
pub mod desktop_follow;
#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub mod fixtures;
pub mod local;
pub mod mode;
pub mod notices;
pub mod policy;
pub mod preferences;
pub mod presenter;
pub mod projection;
pub mod push;
pub mod radio;
pub use pc_rules::text as sanitize;
pub mod service;
pub use pc_rules::content as shared;
pub mod state;
pub mod text;
pub mod wake;

pub use batch::{ForegroundNotificationBatch, NotificationPlan};
pub use mode::{ChatNotifyMode, NotificationPreviewMode};
pub use policy::{NotificationFocus, ServiceDecision};
pub use preferences::{NotificationPreferences, PreferencesStore};
pub use projection::{NotificationPresentation, NotificationRoute};
pub use text::NotificationText;
