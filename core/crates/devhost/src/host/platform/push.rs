// SPDX-License-Identifier: AGPL-3.0-only
//! A phone's push service in a build with push, as the core asks it (#1089): whether the device has what push needs,
//! and what the system answers a request for a token with. It answers as the fake back end's does
//! (src/backend/fake/areas/notifications.ts). The permission is the phone's one answer, which `Notifications` keeps.

use std::sync::Arc;

use async_trait::async_trait;
use pc_domain::{
    notify::push::PushError,
    ports::{
        PushDevice,
        platform::PhoneSystem,
        push::{DeviceEvent, DeviceStatus, Permission, Unavailable},
    },
};
use tokio::sync::mpsc;

use super::notifications::Notifications;

/// What the system does when it is asked for a token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Token {
    Gives,
    /// It never answers.
    Never,
    /// It says it failed.
    Fails,
}

/// A build with push on a phone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PushBuild {
    pub(super) token: Token,
    /// What an Android phone lacks for push: Google Play services, or Firebase in the build. An iPhone needs neither.
    pub(super) lacks: Option<Unavailable>,
}

pub(super) struct PushService {
    notifications: Arc<Notifications>,
    build: PushBuild,
    system: PhoneSystem,
    /// Where what the system says without being asked goes: a token, or that there is none.
    said: mpsc::UnboundedSender<DeviceEvent>,
}

impl PushService {
    /// The service, and what it says, for the core once it is built.
    pub(super) fn new(
        notifications: Arc<Notifications>,
        build: PushBuild,
        system: PhoneSystem,
    ) -> (Self, mpsc::UnboundedReceiver<DeviceEvent>) {
        let (said, hears) = mpsc::unbounded_channel();
        let service = Self {
            notifications,
            build,
            system,
            said,
        };
        (service, hears)
    }

    /// A token as the system's service gives one: hex for APNs, FCM's text for FCM.
    fn token(&self) -> String {
        match self.system {
            PhoneSystem::Ios => "9d3e51c07ab2".repeat(6)[..64].to_owned(),
            PhoneSystem::Android => "dev-host:APA91b-a-token-of-the-dev-host".to_owned(),
        }
    }
}

#[async_trait]
impl PushDevice for PushService {
    async fn status(&self) -> Result<DeviceStatus, PushError> {
        Ok(DeviceStatus {
            permission: self.notifications.now(),
            unavailable: self.build.lacks,
        })
    }

    async fn request_permission(&self) -> Result<bool, PushError> {
        Ok(self.notifications.ask() == Permission::Granted)
    }

    /// The token comes as an event, or does not come.
    async fn register(&self) -> Result<(), PushError> {
        let says = match self.build.token {
            Token::Gives => Some(DeviceEvent::Token {
                token: self.token(),
            }),
            Token::Fails => Some(DeviceEvent::TokenFailed),
            Token::Never => None,
        };
        if let Some(says) = says {
            // Nobody hears it when the world is gone.
            let _ = self.said.send(says);
        }
        Ok(())
    }

    async fn set_auto_init(&self, _: bool) -> Result<(), PushError> {
        Ok(())
    }
}
