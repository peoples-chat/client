// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs, and
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (accountPresence)
//! Push: the device's token, and registering it for the accounts. See plugins/push/README.md.

mod config;
mod flow;
mod restore;
mod types;

pub use config::PushServerConfig;
pub use types::*;

use std::sync::Arc;

use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_push::{DeviceEvent, DeviceStatus, Permission, Push, PushExt, Unavailable};
use tauri_specta::Event;

use self::{
    flow::{Calls, Device, ListedAccount, Notice, PushFlow},
    restore::{Presence, RestoreIntents},
};
use crate::{
    accounts::AccountsChanged,
    error::CommandError,
    runtime::{AppRuntime, OpenRuntime, RuntimeErrorCode, RuntimeLease, RuntimePhase},
};

/// The app's flow, over the plugin and the real runtime.
pub type AppPush = PushFlow<PluginDevice, MarmotCalls>;

/// The plugin, or nothing in tests, where it is as on a desktop system.
pub struct PluginDevice(Option<Push<Wry>>);

impl From<tauri_plugin_push::Error> for PushError {
    fn from(_: tauri_plugin_push::Error) -> Self {
        PushErrorCode::PushUnavailable.into()
    }
}

impl PluginDevice {
    fn plugin(&self) -> Result<&Push<Wry>, PushError> {
        self.0.as_ref().ok_or(PushErrorCode::PushUnavailable.into())
    }
}

impl Device for PluginDevice {
    async fn status(&self) -> Result<DeviceStatus, PushError> {
        match &self.0 {
            Some(plugin) => Ok(plugin.status().await?),
            None => Ok(DeviceStatus {
                permission: Permission::NotDetermined,
                unavailable: Some(Unavailable::Unsupported),
            }),
        }
    }

    async fn request_permission(&self) -> Result<bool, PushError> {
        Ok(self.plugin()?.request_permission().await?)
    }

    async fn register(&self) -> Result<(), PushError> {
        Ok(self.plugin()?.register().await?)
    }

    async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError> {
        Ok(self.plugin()?.set_auto_init(enabled).await?)
    }
}

/// The real runtime.
pub struct MarmotCalls(AppRuntime);

impl MarmotCalls {
    fn lease(&self) -> Result<RuntimeLease<OpenRuntime>, PushError> {
        Ok(self.0.lease()?)
    }

    /// MDK's synchronous calls read the database.
    async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&OpenRuntime) -> Result<T, CommandError> + Send + 'static,
    ) -> Result<T, PushError> {
        let lease = self.lease()?;
        let done = tokio::task::spawn_blocking(move || work(&lease)).await;
        Ok(done.map_err(|_| RuntimeErrorCode::Runtime)??)
    }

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

impl From<RuntimeErrorCode> for PushError {
    fn from(code: RuntimeErrorCode) -> Self {
        Self::Runtime(code.into())
    }
}

impl Calls for MarmotCalls {
    type Lease = RuntimeLease<OpenRuntime>;

    async fn for_user(&self) -> Result<Self::Lease, PushError> {
        Ok(self.0.lease_for_user().await?)
    }

    async fn label(&self, account_ref: &str) -> Result<String, PushError> {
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
        let account = account.to_owned();
        self.blocking(move |open| Ok(open.runtime.notification_settings(&account)?.into()))
            .await
    }

    async fn set_local(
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

    async fn catch_up(&self) -> Result<(), PushError> {
        let lease = self.lease()?;
        lease.runtime.catch_up_accounts().await?;
        Ok(())
    }
}

const PLATFORM: PushPlatform = if cfg!(target_os = "android") {
    PushPlatform::Fcm
} else {
    PushPlatform::Apns
};

/// Puts the flow in the app's hands. The runtime has to be there. It registers when the runtime runs, when the system
/// brings a token, and when the accounts change; nothing at all on a desktop system.
pub(crate) fn launch(app: &AppHandle) {
    let handle = app.clone();
    let intents = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(restore::FILE));
    let push: AppPush = PushFlow::new(
        PluginDevice(Some(app.push())),
        MarmotCalls(app.state::<AppRuntime>().inner().clone()),
        PLATFORM,
        PushServerConfig::of_build(),
        RestoreIntents::open(intents),
        Arc::new(move |notice| {
            // The only failure is a window that is closing, which needs no event.
            let _ = match notice {
                Notice::StatusChanged => PushStatusChanged {}.emit(&handle),
                Notice::RegistrationFailed => PushRegistrationFailed {}.emit(&handle),
            };
        }),
    );
    app.manage(push.clone());
    if cfg!(mobile) {
        follow(app, push);
    }
}

fn follow(app: &AppHandle, push: AppPush) {
    let accounts = push.clone();
    AccountsChanged::listen(app, move |event| {
        let listed = event.payload.list.accounts.into_iter();
        let listed = listed
            .map(|account| ListedAccount {
                account_ref: account.label,
                signed_out: account.signed_out,
            })
            .collect();
        let push = accounts.clone();
        tauri::async_runtime::spawn(async move { push.accounts_changed(listed).await });
    });

    let plugin = app.push();
    let mut states = app.state::<AppRuntime>().subscribe();
    tauri::async_runtime::spawn(async move {
        let events = push.clone();
        // Events come on the plugin's threads, which are not in the Tokio runtime.
        let runtime = tokio::runtime::Handle::current();
        let on_event = move |event: DeviceEvent| {
            let _inside = runtime.enter();
            events.device_event(event);
        };
        let _ = plugin.listen(on_event).await;
        let mut phase = states.borrow_and_update().phase;
        loop {
            match phase {
                RuntimePhase::Running => push.schedule(),
                _ => push.cancel(),
            }
            if states.changed().await.is_err() {
                return;
            }
            phase = states.borrow_and_update().phase;
        }
    });
}

/// For command tests: no device, the real runtime.
#[cfg(test)]
pub(crate) fn without_device(runtime: AppRuntime) -> AppPush {
    PushFlow::new(
        PluginDevice(None),
        MarmotCalls(runtime),
        PLATFORM,
        None,
        RestoreIntents::open(None),
        Arc::new(|_| {}),
    )
}

#[cfg(test)]
mod tests;
