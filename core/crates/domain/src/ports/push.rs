// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (what the coordinator asks the system:
// the permission, a registration for remote notifications) and AppNotifications.swift (authorizationStatus), as the core
// asks for them
//! The device's push service, and the system's question whether the app may notify. What is registered for which
//! account, and when the user is asked, is decided in `notify::push`.
//!
//! The types here are what the system answers with. The push and notify plugins' native sides have types of the same
//! shape, and the app converts between the two.

use std::{fmt, sync::Arc};

use async_trait::async_trait;

use crate::notify::push::PushError;

/// Whether the user lets the app notify.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Permission {
    /// Never asked.
    NotDetermined,
    Denied,
    Granted,
}

/// Why this device has no push service. The first that is missing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unavailable {
    /// A desktop system.
    Unsupported,
    /// Android without Google Play services.
    GooglePlayServices,
    /// An Android build without `google-services.json`.
    Firebase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeviceStatus {
    pub permission: Permission,
    pub unavailable: Option<Unavailable>,
}

/// What the system says without having been asked. Payloads of pushes never get here: a push only wakes the app.
#[derive(Clone, PartialEq, Eq)]
pub enum DeviceEvent {
    /// The device's token: hex for APNs, FCM's text for FCM.
    Token { token: String },
    /// The system gave no token.
    TokenFailed,
}

/// A token names this device to the push service, so it is not for logs.
impl fmt::Debug for DeviceEvent {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Token { .. } => "Token",
            Self::TokenFailed => "TokenFailed",
        })
    }
}

/// The device's side of push. What it says without being asked (a token, or none) is told to the core:
/// `Core::push_device_event`.
#[async_trait]
pub trait PushDevice: Send + Sync + 'static {
    async fn status(&self) -> Result<DeviceStatus, PushError>;

    /// Asks the user to allow notifications. Whether they do.
    async fn request_permission(&self) -> Result<bool, PushError>;

    /// Asks the system for a token, which comes as an event.
    async fn register(&self) -> Result<(), PushError>;

    /// Whether the push service makes tokens by itself (FCM).
    async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError>;
}

#[async_trait]
impl<T: PushDevice + ?Sized> PushDevice for Arc<T> {
    async fn status(&self) -> Result<DeviceStatus, PushError> {
        (**self).status().await
    }

    async fn request_permission(&self) -> Result<bool, PushError> {
        (**self).request_permission().await
    }

    async fn register(&self) -> Result<(), PushError> {
        (**self).register().await
    }

    async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError> {
        (**self).set_auto_init(enabled).await
    }
}

/// The system's question whether the app may notify, in a build without push. None is a desktop system, which asks
/// by itself when the desktop integration first notifies.
#[async_trait]
pub trait PermissionAsker: Send + Sync + 'static {
    /// What holds now, without asking.
    async fn permission(&self) -> Result<Option<Permission>, PushError>;

    /// Asks the user if they were never asked, and answers what holds afterwards.
    async fn request(&self) -> Result<Option<Permission>, PushError>;
}

#[async_trait]
impl<T: PermissionAsker + ?Sized> PermissionAsker for Arc<T> {
    async fn permission(&self) -> Result<Option<Permission>, PushError> {
        (**self).permission().await
    }

    async fn request(&self) -> Result<Option<Permission>, PushError> {
        (**self).request().await
    }
}

/// A system that is never asked: a desktop system, and a test.
pub struct NobodyAsks;

#[async_trait]
impl PermissionAsker for NobodyAsks {
    async fn permission(&self) -> Result<Option<Permission>, PushError> {
        Ok(None)
    }

    async fn request(&self) -> Result<Option<Permission>, PushError> {
        Ok(None)
    }
}

/// A system without a push service, as a desktop system is.
pub struct NoDevice;

#[async_trait]
impl PushDevice for NoDevice {
    async fn status(&self) -> Result<DeviceStatus, PushError> {
        Ok(DeviceStatus {
            permission: Permission::NotDetermined,
            unavailable: Some(Unavailable::Unsupported),
        })
    }

    async fn request_permission(&self) -> Result<bool, PushError> {
        Err(crate::notify::push::PushErrorCode::PushUnavailable.into())
    }

    async fn register(&self) -> Result<(), PushError> {
        Err(crate::notify::push::PushErrorCode::PushUnavailable.into())
    }

    async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError> {
        let _ = enabled;
        Err(crate::notify::push::PushErrorCode::PushUnavailable.into())
    }
}

/// A phone that answers as it was told to, and keeps what it was asked.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::{Mutex, PoisonError};

    use super::*;

    /// Both ports of one system. As it is made: never asked, it grants when it is, and it has a push service.
    pub struct Scripted {
        /// What holds now.
        pub permission: Mutex<Permission>,
        /// What the user answers the question with. It is shown once: afterwards the answer stands, as on both systems.
        pub answers: Permission,
        pub unavailable: Option<Unavailable>,
        /// What it was asked, in that order. Reading what holds is not kept.
        pub asked: Mutex<Vec<String>>,
    }

    impl Default for Scripted {
        fn default() -> Self {
            Self {
                permission: Mutex::new(Permission::NotDetermined),
                answers: Permission::Granted,
                unavailable: None,
                asked: Mutex::default(),
            }
        }
    }

    impl Scripted {
        pub fn asked(&self) -> Vec<String> {
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        }

        fn heard(&self, what: &str) {
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(what.to_owned());
        }

        fn now(&self) -> Permission {
            *self
                .permission
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
        }

        fn ask(&self) -> Permission {
            self.heard("ask");
            let mut now = self
                .permission
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if *now == Permission::NotDetermined {
                *now = self.answers;
            }
            *now
        }
    }

    #[async_trait]
    impl PushDevice for Scripted {
        async fn status(&self) -> Result<DeviceStatus, PushError> {
            Ok(DeviceStatus {
                permission: self.now(),
                unavailable: self.unavailable,
            })
        }

        async fn request_permission(&self) -> Result<bool, PushError> {
            Ok(self.ask() == Permission::Granted)
        }

        async fn register(&self) -> Result<(), PushError> {
            self.heard("register");
            Ok(())
        }

        async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError> {
            self.heard(if enabled {
                "auto init on"
            } else {
                "auto init off"
            });
            Ok(())
        }
    }

    #[async_trait]
    impl PermissionAsker for Scripted {
        async fn permission(&self) -> Result<Option<Permission>, PushError> {
            Ok(Some(self.now()))
        }

        async fn request(&self) -> Result<Option<Permission>, PushError> {
            Ok(Some(self.ask()))
        }
    }
}
