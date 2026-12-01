// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/notification.rs
//! The real runtime, and the calls that need no push: an account's choices about notifications.

use super::{NotificationSettings, PushError};
use crate::{
    error::CommandError,
    runtime::{AppRuntime, OpenRuntime, RuntimeErrorCode, RuntimeLease},
};

/// The real runtime.
pub struct MarmotCalls(AppRuntime);

impl MarmotCalls {
    pub(super) fn new(runtime: AppRuntime) -> Self {
        Self(runtime)
    }

    /// Never brings the runtime back.
    pub(super) fn lease(&self) -> Result<RuntimeLease<OpenRuntime>, PushError> {
        Ok(self.0.lease()?)
    }

    /// Brings the runtime back for something the user asked for.
    pub(super) async fn lease_for_user(&self) -> Result<RuntimeLease<OpenRuntime>, PushError> {
        Ok(self.0.lease_for_user().await?)
    }

    /// MDK's synchronous calls read the database.
    pub(super) async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&OpenRuntime) -> Result<T, CommandError> + Send + 'static,
    ) -> Result<T, PushError> {
        let lease = self.lease()?;
        let done = tokio::task::spawn_blocking(move || work(&lease)).await;
        Ok(done.map_err(|_| RuntimeErrorCode::Runtime)??)
    }

    /// The label of the account with that label, hex id or `npub`: MDK's other calls here know labels only.
    pub(super) async fn find_label(&self, account_ref: &str) -> Result<String, PushError> {
        let account_ref = account_ref.to_owned();
        self.blocking(move |open| {
            let id = marmot_app::account_id_hex_from_ref(&account_ref).ok();
            open.runtime
                .accounts()
                .managed_accounts()?
                .into_iter()
                .find(|account| {
                    account.label == account_ref || Some(&account.account_id_hex) == id.as_ref()
                })
                .map(|account| account.label)
                .ok_or(CommandError::UnknownAccount { account_ref })
        })
        .await
    }

    pub(super) async fn read_settings(
        &self,
        account: &str,
    ) -> Result<NotificationSettings, PushError> {
        let account = account.to_owned();
        self.blocking(move |open| Ok(open.runtime.notification_settings(&account)?.into()))
            .await
    }

    pub(super) async fn write_local(
        &self,
        account: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        let account = account.to_owned();
        self.blocking(move |open| {
            let settings = open
                .runtime
                .set_local_notifications_enabled(&account, enabled)?;
            Ok(settings.into())
        })
        .await
    }
}

impl From<RuntimeErrorCode> for PushError {
    fn from(code: RuntimeErrorCode) -> Self {
        Self::Runtime(code.into())
    }
}
