// SPDX-License-Identifier: AGPL-3.0-only
//! Push: the device's token, and registering it for the accounts. A core that is given a push device
//! (`ports::push::PushDevice`) has the flow over it; one that is given none has what a build without push has: an
//! account's choices about local notifications, and the system's question. The app's builds without the feature
//! `push` give none: see docs/push.md and plugins/push/README.md.

pub mod calls;
pub mod config;
pub mod flow;
pub mod off;
pub mod restore;
mod types;
pub mod wake;

use std::sync::Arc;

pub use config::PushServerConfig;
pub use types::*;

use self::{calls::MarmotCalls, flow::PushFlow};
use crate::ports::push::{DeviceEvent, PermissionAsker, PushDevice};

/// The flow over the device the core was given and the real runtime.
pub type NativePush = PushFlow<Arc<dyn PushDevice>, MarmotCalls>;

/// Without a device: the system's question only.
pub type NoPush = off::NoPush<Arc<dyn PermissionAsker>>;

/// What the commands use.
pub enum AppPush {
    Native(NativePush),
    Off(NoPush),
}

/// One method of both, with the same arguments.
macro_rules! either {
    ($self:ident, $push:ident => $call:expr) => {
        match $self {
            AppPush::Native($push) => $call,
            AppPush::Off($push) => $call,
        }
    };
}

impl AppPush {
    /// An account's choices about notifications.
    pub async fn settings(&self, account_ref: &str) -> Result<NotificationSettings, PushError> {
        either!(self, push => push.settings(account_ref).await)
    }

    /// Turning them on first asks the user to allow notifications.
    pub async fn set_local(
        &self,
        account_ref: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        either!(self, push => push.set_local(account_ref, enabled).await)
    }

    /// A new account's question. Best effort.
    pub async fn enable_by_default(&self, account_ref: &str) {
        either!(self, push => push.enable_by_default(account_ref).await);
    }

    /// What the device has for push, whatever the account.
    pub async fn status(&self) -> Result<PushStatus, PushError> {
        either!(self, push => push.status().await)
    }

    pub async fn set_native(
        &self,
        account_ref: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        either!(self, push => push.set_native(account_ref, enabled).await)
    }

    pub async fn registration(
        &self,
        account_ref: &str,
    ) -> Result<Option<PushRegistration>, PushError> {
        either!(self, push => push.registration(account_ref).await)
    }

    pub async fn sync_now(&self, account_ref: &str) -> Result<PushRegistration, PushError> {
        either!(self, push => push.sync_now(account_ref).await)
    }

    pub async fn request_token(&self) -> Result<(), PushError> {
        either!(self, push => push.request_token().await)
    }

    pub async fn refresh_token(&self) -> Result<(), PushError> {
        either!(self, push => push.refresh_token().await)
    }

    /// An account is about to leave: its push is turned off for the time, and registration stands still until the
    /// exit is finished or dropped.
    pub async fn begin_exit(&self, account_ref: &str) -> Exit {
        match self {
            Self::Native(push) => Exit::Native(push.begin_exit(account_ref).await),
            Self::Off(push) => Exit::Off(push.begin_exit(account_ref).await),
        }
    }

    /// What the device said without being asked: a token, or that there is none. Nothing without a device.
    pub fn device_event(&self, event: DeviceEvent) {
        if let Self::Native(push) = self {
            push.device_event(event);
        }
    }

    /// The flow, where the core has a device.
    pub(crate) fn native(&self) -> Option<&NativePush> {
        match self {
            Self::Native(push) => Some(push),
            Self::Off(_) => None,
        }
    }
}

/// An account exit under way.
pub enum Exit {
    Native(flow::Exit<Arc<dyn PushDevice>, MarmotCalls>),
    Off(off::Exit),
}

impl Exit {
    /// `stayed` when the account is still signed in: its push is turned on again, unless the user chose meanwhile.
    pub async fn finish(self, stayed: bool) {
        match self {
            Self::Native(exit) => exit.finish(stayed).await,
            Self::Off(exit) => exit.finish(stayed).await,
        }
    }
}

/// For tests: a device without push, the real runtime.
#[cfg(test)]
pub(crate) fn without_device(runtime: crate::runtime::AppRuntime) -> NativePush {
    PushFlow::new(
        Arc::new(crate::ports::push::NoDevice),
        MarmotCalls::new(runtime),
        PushPlatform::Apns,
        None,
        restore::RestoreIntents::open(None),
        Arc::new(|_| {}),
    )
}
