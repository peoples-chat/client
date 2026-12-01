// SPDX-License-Identifier: AGPL-3.0-only
//! What a build without the feature `push` has: an account's choices about local notifications. Everything about push
//! answers that there is none. Nothing here runs by itself.

use super::{
    NotificationPermission, NotificationSettings, PLATFORM, PushError, PushErrorCode,
    PushRegistration, PushStatus, PushUnavailable, calls::MarmotCalls,
};
use crate::runtime::AppRuntime;

pub struct NoPush(MarmotCalls);

impl NoPush {
    pub(crate) fn new(runtime: AppRuntime) -> Self {
        Self(MarmotCalls::new(runtime))
    }

    pub async fn settings(&self, account_ref: &str) -> Result<NotificationSettings, PushError> {
        let account = self.0.find_label(account_ref).await?;
        self.0.read_settings(&account).await
    }

    /// Asks the user nothing: the question is the plugin's.
    pub async fn set_local(
        &self,
        account_ref: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        let _lease = self.0.lease_for_user().await?;
        let account = self.0.find_label(account_ref).await?;
        self.0.write_local(&account, enabled).await
    }

    pub async fn status(&self) -> Result<PushStatus, PushError> {
        Ok(PushStatus {
            platform: PLATFORM,
            unavailable: Some(if cfg!(mobile) {
                PushUnavailable::NotConfigured
            } else {
                PushUnavailable::Unsupported
            }),
            permission: NotificationPermission::NotDetermined,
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

pub(crate) struct Exit;

impl Exit {
    pub(crate) async fn finish(self, _stayed: bool) {}
}

#[cfg(test)]
#[path = "off_tests.rs"]
mod tests;
