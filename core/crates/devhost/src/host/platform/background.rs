// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The service of a world's Android phone that keeps the app connected while it is away. As the app's plugin
//! (plugins/background/android): the choice is the device's and is on until it is turned off, Android takes the
//! service's start, and whether the app may notify is the phone's one answer about notifications. No service runs:
//! a world's core is connected for as long as its world is there.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use async_trait::async_trait;
use pc_domain::{
    notify::background::{BackgroundConnection, BackgroundError},
    ports::Background,
};

use super::notifications::Notifications;

pub(super) struct Service {
    notifications: Arc<Notifications>,
    enabled: Mutex<bool>,
}

impl Service {
    pub(super) fn new(notifications: Arc<Notifications>) -> Self {
        Self {
            notifications,
            enabled: Mutex::new(true),
        }
    }

    fn enabled(&self) -> MutexGuard<'_, bool> {
        self.enabled.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[async_trait]
impl Background for Service {
    async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
        Ok(BackgroundConnection {
            available: true,
            enabled: *self.enabled(),
            notifications_allowed: self.notifications.allowed(),
        })
    }

    async fn set_enabled(&self, enabled: bool) -> Result<bool, BackgroundError> {
        *self.enabled() = enabled;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use pc_domain::ports::push::Permission;

    use super::*;

    #[test]
    fn its_choice_is_on_until_it_is_turned_off_and_it_may_notify_when_the_phone_may() {
        crate::host::testing::runtime().block_on(async {
            let notifications = Arc::new(Notifications::new(Permission::NotDetermined));
            let service = Service::new(notifications.clone());
            let status = service.status().await.expect("a status");
            assert!(status.available && status.enabled);
            assert!(!status.notifications_allowed);
            // The owner is asked, and allows.
            notifications.ask();
            let status = service.status().await.expect("a status");
            assert!(status.notifications_allowed);
            assert_eq!(service.set_enabled(false).await.ok(), Some(true));
            assert!(!service.status().await.expect("a status").enabled);
            assert_eq!(service.set_enabled(true).await.ok(), Some(true));
            assert!(service.status().await.expect("a status").enabled);
        });
    }
}
