// SPDX-License-Identifier: AGPL-3.0-only
//! Android's foreground service that keeps the runtime connected while the app is away. Only Android has one. When it
//! is turned on, and what else that needs, is decided in `notify::background`.
//!
//! What the service says without being asked (Android refused its start, or the runtime would not start in it) is
//! told to the core: `Core::background_stopped`.

use async_trait::async_trait;

use crate::notify::background::{BackgroundConnection, BackgroundError, BackgroundErrorCode};

#[async_trait]
pub trait Background: Send + Sync {
    /// The choice the device keeps, and whether the app may notify.
    async fn status(&self) -> Result<BackgroundConnection, BackgroundError>;

    /// Keeps the choice and starts or stops the service. True when Android took the start.
    async fn set_enabled(&self, enabled: bool) -> Result<bool, BackgroundError>;
}

/// A system without the service: every system but Android.
pub struct NoBackground;

#[async_trait]
impl Background for NoBackground {
    async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
        Ok(BackgroundConnection::UNAVAILABLE)
    }

    async fn set_enabled(&self, _enabled: bool) -> Result<bool, BackgroundError> {
        Err(BackgroundErrorCode::BackgroundUnavailable.into())
    }
}

/// An Android phone that answers as it was told to, and keeps what it was asked.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::{Mutex, PoisonError};

    use super::*;

    /// As it is made: the app may notify, Android takes the service's start, and the choice is off.
    pub struct Scripted {
        pub notifications_allowed: bool,
        pub takes_start: bool,
        pub enabled: Mutex<bool>,
        /// What it was told to keep, in that order.
        pub asked: Mutex<Vec<bool>>,
    }

    impl Default for Scripted {
        fn default() -> Self {
            Self {
                notifications_allowed: true,
                takes_start: true,
                enabled: Mutex::new(false),
                asked: Mutex::default(),
            }
        }
    }

    impl Scripted {
        pub fn asked(&self) -> Vec<bool> {
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        }
    }

    #[async_trait]
    impl Background for Scripted {
        async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
            Ok(BackgroundConnection {
                available: true,
                enabled: *self.enabled.lock().unwrap_or_else(PoisonError::into_inner),
                notifications_allowed: self.notifications_allowed,
            })
        }

        async fn set_enabled(&self, enabled: bool) -> Result<bool, BackgroundError> {
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(enabled);
            let started = enabled && self.takes_start;
            // As the plugin does: a start Android did not take leaves the choice off.
            *self.enabled.lock().unwrap_or_else(PoisonError::into_inner) = started;
            Ok(started)
        }
    }
}
