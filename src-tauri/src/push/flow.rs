// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (432-775),
// NativePushRegistrationPolicy.swift, AppNotifications.swift (refreshApnsToken) and AppState.swift (push around an
// account exit), and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/
// NotificationDeliveryControllerNativePushSync.kt and NotificationDeliveryControllerPushClears.kt (FCM's auto-init)
//! Registering this device's push token for the accounts that want push.
//!
//! One thing at a time writes registrations: `work` is held for it. A sync that is no longer the newest stops before its
//! next account.

use std::{
    collections::BTreeSet,
    future::Future,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};

use tauri_plugin_push::{DeviceEvent, DeviceStatus, Permission, Unavailable};
use tokio::sync::{Mutex as AsyncMutex, MutexGuard as AsyncMutexGuard, watch};
use zeroize::Zeroizing;

use super::{
    NotificationPermission, NotificationSettings, PushError, PushErrorCode, PushPlatform,
    PushRegistration, PushServerConfig, PushStatus, PushUnavailable,
    restore::{Presence, RestoreIntents},
};

const TOKEN_TIMEOUT: Duration = Duration::from_secs(10);

/// The device's side: the plugin, or a fake.
pub trait Device: Send + Sync + 'static {
    fn status(&self) -> impl Future<Output = Result<DeviceStatus, PushError>> + Send;
    fn request_permission(&self) -> impl Future<Output = Result<bool, PushError>> + Send;
    /// Asks for the token, which comes as an event.
    fn register(&self) -> impl Future<Output = Result<(), PushError>> + Send;
    fn set_auto_init(&self, enabled: bool) -> impl Future<Output = Result<(), PushError>> + Send;
}

pub struct ListedAccount {
    pub account_ref: String,
    pub signed_out: bool,
}

fn labels(accounts: &[ListedAccount]) -> BTreeSet<String> {
    accounts
        .iter()
        .map(|account| account.account_ref.clone())
        .collect()
}

/// MDK's side. All but `for_user` fail while the runtime is not running, and never bring it back.
pub trait Calls: Send + Sync + 'static {
    /// Keeps the runtime open.
    type Lease: Send;

    /// Brings the runtime back for something the user asked for.
    fn for_user(&self) -> impl Future<Output = Result<Self::Lease, PushError>> + Send;
    /// The label of the account with that label, hex id or `npub`: MDK's other calls here know labels only.
    fn label(&self, account_ref: &str) -> impl Future<Output = Result<String, PushError>> + Send;
    fn accounts(&self) -> impl Future<Output = Result<Vec<ListedAccount>, PushError>> + Send;
    fn presence(&self, account: &str) -> impl Future<Output = Presence> + Send;
    fn settings(
        &self,
        account: &str,
    ) -> impl Future<Output = Result<NotificationSettings, PushError>> + Send;
    fn set_local(
        &self,
        account: &str,
        enabled: bool,
    ) -> impl Future<Output = Result<NotificationSettings, PushError>> + Send;
    fn set_native(
        &self,
        account: &str,
        enabled: bool,
    ) -> impl Future<Output = Result<NotificationSettings, PushError>> + Send;
    fn registration(
        &self,
        account: &str,
    ) -> impl Future<Output = Result<Option<PushRegistration>, PushError>> + Send;
    fn upsert(
        &self,
        account: &str,
        platform: PushPlatform,
        token: &str,
        config: &PushServerConfig,
    ) -> impl Future<Output = Result<PushRegistration, PushError>> + Send;
    fn clear(&self, account: &str) -> impl Future<Output = Result<(), PushError>> + Send;
    fn catch_up(&self) -> impl Future<Output = Result<(), PushError>> + Send;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Notice {
    StatusChanged,
    RegistrationFailed,
}

type Notify = Arc<dyn Fn(Notice) + Send + Sync>;

#[derive(Default)]
struct TokenState {
    token: Option<Zeroizing<String>>,
    failed: bool,
}

struct Inner<D, C> {
    device: D,
    calls: C,
    platform: PushPlatform,
    config: Option<PushServerConfig>,
    intents: RestoreIntents,
    notify: Notify,
    token: watch::Sender<TokenState>,
    /// Held by whatever writes registrations.
    work: AsyncMutex<()>,
    /// The number of the newest sync. A sync with another one is cancelled.
    sync: AtomicU64,
    /// Account exits under way.
    exits: AtomicUsize,
    failure_told: AtomicBool,
    catching_up: AtomicBool,
    catch_up_again: AtomicBool,
    /// The accounts on this device, signed out or not, once they were read.
    known: Mutex<Option<BTreeSet<String>>>,
}

/// Clones share one flow.
pub struct PushFlow<D, C> {
    inner: Arc<Inner<D, C>>,
}

impl<D, C> Clone for PushFlow<D, C> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<D: Device, C: Calls> PushFlow<D, C> {
    pub(super) fn new(
        device: D,
        calls: C,
        platform: PushPlatform,
        config: Option<PushServerConfig>,
        intents: RestoreIntents,
        notify: Notify,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                device,
                calls,
                platform,
                config,
                intents,
                notify,
                token: watch::Sender::new(TokenState::default()),
                work: AsyncMutex::new(()),
                sync: AtomicU64::new(0),
                exits: AtomicUsize::new(0),
                failure_told: AtomicBool::new(false),
                catching_up: AtomicBool::new(false),
                catch_up_again: AtomicBool::new(false),
                known: Mutex::new(None),
            }),
        }
    }

    #[cfg(test)]
    pub(super) fn calls(&self) -> &C {
        &self.inner.calls
    }

    #[cfg(test)]
    pub(super) fn device(&self) -> &D {
        &self.inner.device
    }

    /// What the device has for push.
    pub async fn status(&self) -> Result<PushStatus, PushError> {
        let device = self.inner.device.status().await?;
        let state = self.inner.token.borrow();
        Ok(PushStatus {
            platform: self.inner.platform,
            unavailable: self.inner.unavailable(&device),
            permission: match device.permission {
                Permission::NotDetermined => NotificationPermission::NotDetermined,
                Permission::Denied => NotificationPermission::Denied,
                Permission::Granted => NotificationPermission::Granted,
            },
            token_received: state.token.is_some(),
            token_failed: state.failed,
        })
    }

    pub async fn settings(&self, account_ref: &str) -> Result<NotificationSettings, PushError> {
        let account = self.inner.calls.label(account_ref).await?;
        self.inner.calls.settings(&account).await
    }

    pub async fn registration(
        &self,
        account_ref: &str,
    ) -> Result<Option<PushRegistration>, PushError> {
        let account = self.inner.calls.label(account_ref).await?;
        self.inner.calls.registration(&account).await
    }

    /// Turning notifications on first asks the user to allow them.
    pub async fn set_local(
        &self,
        account_ref: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        // This asks on phones only: what notifies on a desktop system asks there.
        let asks = enabled
            && self.inner.device.status().await?.unavailable != Some(Unavailable::Unsupported);
        if asks && !self.inner.device.request_permission().await? {
            return Err(PushErrorCode::PermissionDenied.into());
        }
        let _lease = self.inner.calls.for_user().await?;
        let account = self.inner.calls.label(account_ref).await?;
        self.inner.calls.set_local(&account, enabled).await
    }

    pub async fn set_native(
        &self,
        account_ref: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        if enabled {
            if self.inner.config.is_none() {
                return Err(PushErrorCode::PushNotConfigured.into());
            }
            let status = self.inner.device.status().await?;
            if self.inner.unavailable(&status).is_some() {
                return Err(PushErrorCode::PushUnavailable.into());
            }
            self.request_permission_and_register().await?;
            self.enable(account_ref).await
        } else {
            self.disable(account_ref).await
        }
    }

    /// Asks for the permission, then for a token. The token comes later.
    pub async fn request_token(&self) -> Result<(), PushError> {
        self.request_permission_and_register().await
    }

    /// Forgets the token and asks for a new one. Registering it follows.
    pub async fn refresh_token(&self) -> Result<(), PushError> {
        if self.inner.device.status().await?.permission != Permission::Granted {
            return Err(PushErrorCode::PermissionDenied.into());
        }
        self.inner.token.send_replace(TokenState::default());
        (self.inner.notify)(Notice::StatusChanged);
        self.inner.register().await?;
        self.inner.wait_for_token().await
    }

    /// Registers one account now, such as when the user tries again.
    pub async fn sync_now(&self, account_ref: &str) -> Result<PushRegistration, PushError> {
        let _lease = self.inner.calls.for_user().await?;
        let account = self.inner.calls.label(account_ref).await?;
        let _work = self.inner.work.lock().await;
        self.inner.sync_account(&account).await
    }

    /// Notifications and push for an account that was just added. Best effort: the account is there either way.
    pub(super) async fn enable_by_default(&self, account: &str) {
        let Ok(granted) = self.inner.device.request_permission().await else {
            return;
        };
        let local = self.inner.calls.set_local(account, granted).await;
        if !granted || local.is_err() || self.inner.config.is_none() {
            return;
        }
        let Ok(status) = self.inner.device.status().await else {
            return;
        };
        if self.inner.unavailable(&status).is_none() && self.inner.register().await.is_ok() {
            let _ = self.enable(account).await;
        }
    }

    /// The accounts changed. One that was not listed before gets notifications by default, when push can be used. One that
    /// signs in again keeps what the user chose.
    pub(super) async fn accounts_changed(&self, listed: Vec<ListedAccount>) {
        if self.inner.config.is_none() {
            return;
        }
        let added: Vec<String> = match self.inner.known().replace(labels(&listed)) {
            // Nothing was read yet, so nothing tells a new account from an old one.
            None => Vec::new(),
            Some(before) => listed
                .into_iter()
                .filter(|account| !account.signed_out && !before.contains(&account.account_ref))
                .map(|account| account.account_ref)
                .collect(),
        };
        for account in added {
            self.enable_by_default(&account).await;
        }
        self.schedule();
    }

    pub(super) fn device_event(&self, event: DeviceEvent) {
        match event {
            DeviceEvent::Token { token } if token.is_empty() => {}
            DeviceEvent::Token { token } => {
                self.inner.token.send_replace(TokenState {
                    token: Some(Zeroizing::new(token)),
                    failed: false,
                });
                (self.inner.notify)(Notice::StatusChanged);
                self.schedule();
            }
            DeviceEvent::TokenFailed => {
                self.inner.token.send_modify(|state| state.failed = true);
                (self.inner.notify)(Notice::StatusChanged);
            }
            DeviceEvent::Wake => self.catch_up(),
        }
    }

    /// Registers every account that wants push, in the background. Replaces a sync that has not ended.
    pub(super) fn schedule(&self) {
        if self.inner.exits.load(Ordering::SeqCst) > 0 {
            return;
        }
        let number = self.inner.cancel();
        let inner = self.inner.clone();
        tokio::spawn(async move {
            // The earlier sync ends first: two must not write registrations at once.
            let _work = inner.work.lock().await;
            inner.sync(number).await;
        });
    }

    /// Stops the sync before its next account, such as when the runtime closes.
    pub(super) fn cancel(&self) {
        self.inner.cancel();
    }

    /// Fetches what a push announced. Wakes that come meanwhile cause one more pass.
    fn catch_up(&self) {
        self.inner.catch_up_again.store(true, Ordering::SeqCst);
        if self.inner.catching_up.swap(true, Ordering::SeqCst) {
            return;
        }
        let inner = self.inner.clone();
        tokio::spawn(async move {
            loop {
                while inner.catch_up_again.swap(false, Ordering::SeqCst) {
                    // Best effort: the live subscriptions and the next start fetch as well.
                    let _ = inner.calls.catch_up().await;
                }
                inner.catching_up.store(false, Ordering::SeqCst);
                // A wake between the last look and the line above saw a pass that was about to end.
                let more = inner.catch_up_again.load(Ordering::SeqCst)
                    && !inner.catching_up.swap(true, Ordering::SeqCst);
                if !more {
                    return;
                }
            }
        });
    }

    /// Takes push from an account that is about to be signed out or removed: MDK keeps the registration otherwise. Nothing
    /// registers until the exit ends.
    pub(crate) async fn begin_exit(&self, account_ref: &str) -> Exit<D, C> {
        self.inner.exits.fetch_add(1, Ordering::SeqCst);
        // Made at once, so that a caller that stops waiting still ends the exit.
        let mut exit = Exit {
            flow: self.clone(),
            account: None,
        };
        let _work = self.inner.cancel_and_drain().await;
        let calls = &self.inner.calls;
        // Signing out brings the runtime back, so this does as well. If it cannot, signing out fails too.
        let Ok(_lease) = calls.for_user().await else {
            return exit;
        };
        let Ok(account) = calls.label(account_ref).await else {
            return exit;
        };
        let Ok(settings) = calls.settings(&account).await else {
            return exit;
        };
        if settings.native_push_enabled {
            self.inner.intents.mark(&account);
            exit.account = Some(account.clone());
        }
        let registered = !matches!(calls.registration(&account).await, Ok(None));
        if settings.native_push_enabled || registered {
            let _ = calls.clear(&account).await;
            let _ = calls.set_native(&account, false).await;
        }
        exit
    }

    async fn request_permission_and_register(&self) -> Result<(), PushError> {
        if !self.inner.device.request_permission().await? {
            return Err(PushErrorCode::PermissionDenied.into());
        }
        self.inner.register().await
    }

    async fn enable(&self, account_ref: &str) -> Result<NotificationSettings, PushError> {
        let _work = self.inner.cancel_and_drain().await;
        let _lease = self.inner.calls.for_user().await?;
        let account = &self.inner.calls.label(account_ref).await?;
        let settings = self.inner.calls.set_native(account, true).await?;
        match self.inner.register_enabled(account).await {
            Ok(()) => {
                self.inner.intents.clear(account);
                Ok(settings)
            }
            Err(error) => {
                let _ = self.inner.calls.set_native(account, false).await;
                self.inner.settle_auto_init().await;
                Err(error)
            }
        }
    }

    async fn disable(&self, account_ref: &str) -> Result<NotificationSettings, PushError> {
        let _work = self.inner.cancel_and_drain().await;
        let _lease = self.inner.calls.for_user().await?;
        let account = &self.inner.calls.label(account_ref).await?;
        let settings = self.inner.calls.set_native(account, false).await?;
        if let Err(error) = self.inner.calls.clear(account).await {
            let _ = self.inner.calls.set_native(account, true).await;
            return Err(error);
        }
        // This choice is newer than what an interrupted exit left to give back. `work` keeps a sync from doing so first.
        self.inner.intents.clear(account);
        self.inner.settle_auto_init().await;
        Ok(settings)
    }
}

impl<D: Device, C: Calls> Inner<D, C> {
    fn known(&self) -> MutexGuard<'_, Option<BTreeSet<String>>> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn current_token(&self) -> Option<Zeroizing<String>> {
        self.token.borrow().token.clone()
    }

    /// Asks for the token. An earlier failure says nothing about this time.
    async fn register(&self) -> Result<(), PushError> {
        self.token.send_modify(|state| state.failed = false);
        let asked = self.device.register().await;
        if asked.is_err() {
            self.token.send_modify(|state| state.failed = true);
        }
        asked
    }

    /// The first prerequisite that is missing.
    fn unavailable(&self, device: &DeviceStatus) -> Option<PushUnavailable> {
        match device.unavailable {
            Some(Unavailable::Unsupported) => Some(PushUnavailable::Unsupported),
            _ if self.config.is_none() => Some(PushUnavailable::NotConfigured),
            Some(Unavailable::GooglePlayServices) => Some(PushUnavailable::GooglePlayServices),
            Some(Unavailable::Firebase) => Some(PushUnavailable::Firebase),
            None => None,
        }
    }

    fn cancel(&self) -> u64 {
        self.sync.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Cancels the sync and waits until it has ended. Nothing else registers while the guard is held.
    async fn cancel_and_drain(&self) -> AsyncMutexGuard<'_, ()> {
        self.cancel();
        self.work.lock().await
    }

    fn is_current(&self, sync: u64) -> bool {
        self.sync.load(Ordering::SeqCst) == sync
    }

    async fn sync_account(&self, account: &str) -> Result<PushRegistration, PushError> {
        let config = self
            .config
            .as_ref()
            .ok_or(PushErrorCode::PushNotConfigured)?;
        let token = self
            .current_token()
            .ok_or(PushErrorCode::MissingPushToken)?;
        self.calls
            .upsert(account, self.platform, &token, config)
            .await
    }

    /// Registers an account whose push was just turned on. APNs brings its token when it likes, and the sync that follows
    /// registers it, so a missing one is no failure. FCM answers, and push counts as on only once it is registered.
    async fn register_enabled(&self, account: &str) -> Result<(), PushError> {
        if self.platform == PushPlatform::Fcm && self.current_token().is_none() {
            self.wait_for_token().await?;
        }
        match self.sync_account(account).await {
            Ok(_) => {}
            Err(error) if error.is(PushErrorCode::MissingPushToken) => {}
            Err(error) => return Err(error),
        }
        if self.platform == PushPlatform::Fcm {
            let _ = self.device.set_auto_init(true).await;
        }
        Ok(())
    }

    /// Waits for the token that was asked for.
    async fn wait_for_token(&self) -> Result<(), PushError> {
        let mut states = self.token.subscribe();
        let waited = tokio::time::timeout(
            TOKEN_TIMEOUT,
            states.wait_for(|state| state.failed || state.token.is_some()),
        )
        .await;
        match waited {
            Ok(Ok(state)) if state.token.is_some() && !state.failed => Ok(()),
            Ok(Ok(_)) => Err(PushErrorCode::PushTokenFailed.into()),
            _ => Err(PushErrorCode::PushTokenTimedOut.into()),
        }
    }

    /// Turns push on again for accounts that an exit left without it, although they stayed.
    async fn restore_pending(&self) {
        for account in self.intents.accounts() {
            match self.calls.presence(&account).await {
                Presence::SignedIn => {
                    if self.calls.set_native(&account, true).await.is_ok() {
                        self.intents.clear(&account);
                    }
                }
                Presence::SignedOut | Presence::Removed => self.intents.clear(&account),
                Presence::Unknown => {}
            }
        }
    }

    /// The signed-in accounts that want push. None when that cannot be read.
    async fn enabled_accounts(&self) -> Option<Vec<String>> {
        let accounts = self.calls.accounts().await.ok()?;
        self.known().get_or_insert_with(|| labels(&accounts));
        let signed_in: BTreeSet<String> = accounts
            .into_iter()
            .filter(|account| !account.signed_out)
            .map(|account| account.account_ref)
            .collect();
        let mut enabled = Vec::new();
        for account in signed_in {
            // Settings that cannot be read are asked for again by the next sync.
            if let Ok(settings) = self.calls.settings(&account).await
                && settings.native_push_enabled
            {
                enabled.push(account);
            }
        }
        Some(enabled)
    }

    /// Lets FCM renew its token by itself only while an account uses push.
    async fn settle_auto_init(&self) {
        if self.platform != PushPlatform::Fcm {
            return;
        }
        if let Some(enabled) = self.enabled_accounts().await {
            let _ = self.device.set_auto_init(!enabled.is_empty()).await;
        }
    }

    async fn sync(&self, number: u64) {
        if !self.is_current(number) {
            return;
        }
        self.restore_pending().await;
        let Some(accounts) = self.enabled_accounts().await else {
            return;
        };
        let Ok(status) = self.device.status().await else {
            return;
        };
        if self.unavailable(&status).is_some() {
            return;
        }
        let granted = status.permission == Permission::Granted;
        if self.platform == PushPlatform::Fcm {
            let _ = self
                .device
                .set_auto_init(granted && !accounts.is_empty())
                .await;
            if !granted {
                return;
            }
        }
        if accounts.is_empty() {
            return;
        }
        if self.current_token().is_none() {
            if granted {
                let _ = self.register().await;
            }
            // The token's arrival starts the next sync.
            return;
        }
        let mut failed = false;
        for account in accounts {
            if !self.is_current(number) {
                return;
            }
            match self.sync_account(&account).await {
                Ok(_) => {}
                Err(error) if error.is(PushErrorCode::MissingPushToken) => return,
                // The runtime closed under it, which is no fault of the registration.
                Err(PushError::Runtime(_)) => return,
                Err(_) => failed = true,
            }
        }
        let told = self.failure_told.swap(failed, Ordering::SeqCst);
        if failed && !told {
            (self.notify)(Notice::RegistrationFailed);
        }
    }
}

/// An account exit under way. Registration stands still until it is dropped.
pub(crate) struct Exit<D: Device, C: Calls> {
    flow: PushFlow<D, C>,
    /// The account whose push was turned off for it.
    account: Option<String>,
}

impl<D: Device, C: Calls> Exit<D, C> {
    /// `stayed` when the account is still signed in: its push is turned on again, unless the user chose meanwhile.
    pub(crate) async fn finish(mut self, stayed: bool) {
        let Some(account) = self.account.take() else {
            return;
        };
        let inner = &self.flow.inner;
        let _work = inner.work.lock().await;
        if !stayed {
            inner.intents.clear(&account);
        } else if inner.intents.contains(&account) {
            // A runtime that is closing refuses it. The intent then waits for the next sync.
            if inner.calls.set_native(&account, true).await.is_ok() {
                inner.intents.clear(&account);
            }
        }
    }
}

impl<D: Device, C: Calls> Drop for Exit<D, C> {
    fn drop(&mut self) {
        self.flow.inner.exits.fetch_sub(1, Ordering::SeqCst);
        if tokio::runtime::Handle::try_current().is_ok() {
            self.flow.schedule();
        }
    }
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
