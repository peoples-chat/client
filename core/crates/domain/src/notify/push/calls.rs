// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs, and
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (accountPresence)
//! The real runtime: an account's choices about notifications, and what the push flow asks MDK.

use super::{
    NotificationSettings, PushError, PushPlatform, PushRegistration, PushServerConfig,
    flow::{Calls, ListedAccount},
    restore::Presence,
};
use crate::{
    error::CommandError,
    runtime::{AppRuntime, OpenRuntime, RuntimeErrorCode, RuntimeLease},
};

/// The real runtime.
pub struct MarmotCalls(AppRuntime);

impl MarmotCalls {
    pub(crate) fn new(runtime: AppRuntime) -> Self {
        Self(runtime)
    }

    /// Never brings the runtime back.
    pub(crate) fn lease(&self) -> Result<RuntimeLease<OpenRuntime>, PushError> {
        Ok(self.0.lease()?)
    }

    /// Brings the runtime back for something the user asked for.
    pub(crate) async fn lease_for_user(&self) -> Result<RuntimeLease<OpenRuntime>, PushError> {
        Ok(self.0.lease_for_user().await?)
    }

    /// MDK's synchronous calls read the database.
    pub(crate) async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&OpenRuntime) -> Result<T, CommandError> + Send + 'static,
    ) -> Result<T, PushError> {
        let lease = self.lease()?;
        let done = tokio::task::spawn_blocking(move || work(&lease)).await;
        Ok(done.map_err(|_| RuntimeErrorCode::Runtime)??)
    }

    /// The label of the account with that label, hex id or `npub`: MDK's other calls here know labels only.
    pub(crate) async fn find_label(&self, account_ref: &str) -> Result<String, PushError> {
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

    pub(crate) async fn read_settings(
        &self,
        account: &str,
    ) -> Result<NotificationSettings, PushError> {
        let account = account.to_owned();
        self.blocking(move |open| Ok(open.runtime.notification_settings(&account)?.into()))
            .await
    }

    pub(crate) async fn write_local(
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

impl MarmotCalls {
    async fn list(&self) -> Result<Vec<ListedAccount>, PushError> {
        self.blocking(|open| {
            let accounts = open.runtime.accounts().managed_accounts()?;
            Ok(accounts
                .into_iter()
                .map(|account| ListedAccount {
                    account_ref: account.label,
                    signed_out: account.signed_out,
                })
                .collect())
        })
        .await
    }
}

impl Calls for MarmotCalls {
    type Lease = RuntimeLease<OpenRuntime>;

    async fn for_user(&self) -> Result<Self::Lease, PushError> {
        self.lease_for_user().await
    }

    async fn label(&self, account_ref: &str) -> Result<String, PushError> {
        self.find_label(account_ref).await
    }

    async fn accounts(&self) -> Result<Vec<ListedAccount>, PushError> {
        self.list().await
    }

    async fn presence(&self, account: &str) -> Presence {
        let Ok(accounts) = self.list().await else {
            return Presence::Unknown;
        };
        if let Some(listed) = accounts.iter().find(|listed| listed.account_ref == account) {
            return if listed.signed_out {
                Presence::SignedOut
            } else {
                Presence::SignedIn
            };
        }
        // The list skips records it cannot read. This read does not.
        let account = account.to_owned();
        let read = self
            .blocking(move |open| Ok(open.runtime.account_setup_readiness(&account)?))
            .await;
        match read {
            Err(PushError::Command(CommandError::UnknownAccount { .. })) => Presence::Removed,
            _ => Presence::Unknown,
        }
    }

    async fn settings(&self, account: &str) -> Result<NotificationSettings, PushError> {
        self.read_settings(account).await
    }

    async fn set_local(
        &self,
        account: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        self.write_local(account, enabled).await
    }

    async fn set_native(
        &self,
        account: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        let lease = self.lease()?;
        let settings = lease.runtime.set_native_push_enabled(account, enabled);
        Ok(settings.await?.into())
    }

    async fn registration(&self, account: &str) -> Result<Option<PushRegistration>, PushError> {
        let account = account.to_owned();
        self.blocking(move |open| Ok(open.runtime.push_registration(&account)?.map(Into::into)))
            .await
    }

    async fn upsert(
        &self,
        account: &str,
        platform: PushPlatform,
        token: &str,
        config: &PushServerConfig,
    ) -> Result<PushRegistration, PushError> {
        let lease = self.lease()?;
        let synced = lease.runtime.upsert_push_registration(
            account,
            platform.into(),
            token,
            &config.server_pubkey_hex,
            Some(config.relay_hint.clone()),
        );
        Ok(synced.await?.registration.into())
    }

    async fn clear(&self, account: &str) -> Result<(), PushError> {
        let lease = self.lease()?;
        // What could not be shared yet is kept by MDK, which tries again: the registration is cleared.
        lease.runtime.clear_push_registration(account).await?;
        Ok(())
    }
}

impl From<RuntimeErrorCode> for PushError {
    fn from(code: RuntimeErrorCode) -> Self {
        Self::Runtime(code.into())
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
