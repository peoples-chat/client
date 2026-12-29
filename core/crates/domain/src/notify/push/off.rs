// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (setLocalNotificationsEnabled: the
// question when local notifications are turned on; enableNotificationsByDefault: the question after a new account) and
// AppNotifications.swift (authorizationStatus), without push
//! What a build without the feature `push` has: an account's choices about local notifications, and the system's question
//! whether the app may notify, which the notify plugin asks. Everything about push answers that there is none.

use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex, PoisonError},
};

use super::{
    NotificationPermission, NotificationSettings, PushError, PushErrorCode, PushPlatform,
    PushRegistration, PushStatus, PushUnavailable, calls::MarmotCalls,
};
/// The system's question: the port, which the app implements over the notify plugin, or a fake.
pub use crate::ports::push::PermissionAsker as Asker;
use crate::{ports::push::Permission, runtime::AppRuntime};

pub struct NoPush<A: Asker = Arc<dyn Asker>> {
    calls: MarmotCalls,
    asker: A,
    /// The push service a token of this system would be for.
    platform: PushPlatform,
    /// Whether this is a phone: a desktop system has no push at all, a phone's build names no server.
    phone: bool,
    /// The accounts that had their defaults in this run: the setup of a new one can say more than once that it is done.
    defaulted: Mutex<BTreeSet<String>>,
}

impl<A: Asker> NoPush<A> {
    pub(crate) fn with_asker(
        runtime: AppRuntime,
        asker: A,
        platform: PushPlatform,
        phone: bool,
    ) -> Self {
        Self {
            calls: MarmotCalls::new(runtime),
            asker,
            platform,
            phone,
            defaulted: Mutex::default(),
        }
    }

    pub async fn settings(&self, account_ref: &str) -> Result<NotificationSettings, PushError> {
        let account = self.calls.find_label(account_ref).await?;
        self.calls.read_settings(&account).await
    }

    /// Turning them on first asks the user to allow notifications, on phones. A refusal leaves the choice as it was.
    pub async fn set_local(
        &self,
        account_ref: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        if enabled
            && matches!(self.asker.request().await?, Some(answer) if answer != Permission::Granted)
        {
            return Err(PushErrorCode::PermissionDenied.into());
        }
        let _lease = self.calls.lease_for_user().await?;
        let account = self.calls.find_label(account_ref).await?;
        self.calls.write_local(&account, enabled).await
    }

    /// A new account here, made or signed in with its key: asks the user to allow notifications, and turns the account's
    /// on when they do, off when they do not. Best effort: the account is there either way. Nothing on a desktop system,
    /// and nothing for an account that had this in this run already.
    pub(crate) async fn enable_by_default(&self, account_ref: &str) {
        let first = self
            .defaulted
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(account_ref.to_owned());
        if !first {
            return;
        }
        let Ok(Some(answer)) = self.asker.request().await else {
            return;
        };
        let Ok(account) = self.calls.find_label(account_ref).await else {
            return;
        };
        let _ = self
            .calls
            .write_local(&account, answer == Permission::Granted)
            .await;
    }

    /// The device's permission is the system's; push is not there.
    pub async fn status(&self) -> Result<PushStatus, PushError> {
        let permission = self
            .asker
            .permission()
            .await?
            .map_or(NotificationPermission::NotDetermined, Into::into);
        Ok(PushStatus {
            platform: self.platform,
            unavailable: Some(if self.phone {
                PushUnavailable::NotConfigured
            } else {
                PushUnavailable::Unsupported
            }),
            permission,
            token_received: false,
            token_failed: false,
        })
    }

    pub async fn set_native(
        &self,
        _account_ref: &str,
        _enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        Err(PushErrorCode::PushUnavailable.into())
    }

    pub async fn registration(
        &self,
        _account_ref: &str,
    ) -> Result<Option<PushRegistration>, PushError> {
        Err(PushErrorCode::PushUnavailable.into())
    }

    pub async fn sync_now(&self, _account_ref: &str) -> Result<PushRegistration, PushError> {
        Err(PushErrorCode::PushUnavailable.into())
    }

    pub async fn request_token(&self) -> Result<(), PushError> {
        Err(PushErrorCode::PushUnavailable.into())
    }

    pub async fn refresh_token(&self) -> Result<(), PushError> {
        Err(PushErrorCode::PushUnavailable.into())
    }

    /// An account that leaves has no registration to take back: no build that could make one was released.
    pub(crate) async fn begin_exit(&self, _account_ref: &str) -> Exit {
        Exit
    }
}

pub struct Exit;

impl Exit {
    pub(crate) async fn finish(self, _stayed: bool) {}
}

#[cfg(test)]
#[path = "off_tests.rs"]
mod tests;
