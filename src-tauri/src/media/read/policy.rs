// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AttachmentPolicyBridge.swift
//! Grants and revokes automatic downloads. On every change of the network, a preference or the accounts, MDK first takes
//! back what it was allowed, for all accounts and in the order of the changes; then each account is granted what its user
//! allows now, unless another change came since.

use std::{
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::oneshot;

use super::auto_download::{AutoDownload, FILE, Permission};
use crate::{
    accounts::AccountsChanged,
    error::CommandError,
    events::AppFocusChanged,
    runtime::{
        AppRuntime, OpenRuntime, RuntimeError, RuntimeErrorCode, RuntimeLease, RuntimePhase,
    },
    subscriptions::OpenError,
};

/// An account's limits. `automatic` is always on: what the app may download by itself is decided by network and kind.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDownloadPolicy {
    pub automatic: bool,
    #[specta(type = u32)]
    pub retained_bytes: u64,
    #[specta(type = u32)]
    pub disk_reserve: u64,
    #[specta(type = u32)]
    pub transfer_limit: u64,
}

impl From<app::AttachmentDownloadPolicy> for AttachmentDownloadPolicy {
    fn from(value: app::AttachmentDownloadPolicy) -> Self {
        Self {
            automatic: value.automatic,
            retained_bytes: value.retained_bytes,
            disk_reserve: value.disk_reserve,
            transfer_limit: value.transfer_limit,
        }
    }
}

impl From<AttachmentDownloadPolicy> for app::AttachmentDownloadPolicy {
    fn from(value: AttachmentDownloadPolicy) -> Self {
        Self {
            automatic: value.automatic,
            retained_bytes: value.retained_bytes,
            disk_reserve: value.disk_reserve,
            transfer_limit: value.transfer_limit,
        }
    }
}

/// What may be downloaded automatically changed: ask again for what is on the screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
pub struct AttachmentPermissionChanged {}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct PolicyAccount {
    pub(crate) account_id_hex: String,
    pub(crate) label: String,
    pub(crate) signed_out: bool,
}

/// The calls of one running runtime that the bridge puts in order.
pub(crate) trait PolicyRuntime: Send + Sync + 'static {
    fn accounts(&self) -> impl Future<Output = Result<Vec<PolicyAccount>, OpenError>> + Send;
    /// None without an unfinished setup.
    fn onboarding_ready(
        &self,
        account_id_hex: &str,
    ) -> impl Future<Output = Result<Option<bool>, OpenError>> + Send;
    fn begin_update(
        &self,
        account_id_hex: &str,
    ) -> impl Future<Output = Result<String, OpenError>> + Send;
    fn policy(
        &self,
        account_id_hex: &str,
    ) -> impl Future<Output = Result<AttachmentDownloadPolicy, OpenError>> + Send;
    fn set_policy(
        &self,
        account_id_hex: &str,
        policy: AttachmentDownloadPolicy,
    ) -> impl Future<Output = Result<(), OpenError>> + Send;
    fn grant(
        &self,
        account_id_hex: &str,
        generation: String,
        permission: Permission,
    ) -> impl Future<Output = Result<bool, OpenError>> + Send;
}

/// Why a change was not carried out.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Stopped {
    /// Another change came, or the runtime went.
    Superseded,
    /// The limits were no account's.
    Unavailable,
    Failed(OpenError),
}

impl From<OpenError> for Stopped {
    fn from(error: OpenError) -> Self {
        Self::Failed(error)
    }
}

impl From<Stopped> for OpenError {
    fn from(stopped: Stopped) -> Self {
        let details = match stopped {
            Stopped::Failed(error) => return error,
            Stopped::Superseded => "the change of the attachment policy was superseded",
            Stopped::Unavailable => "the account has no attachment policy now",
        };
        CommandError::Runtime {
            details: details.to_owned(),
        }
        .into()
    }
}

/// New limits for the account with this id or label.
pub(crate) struct Limits {
    pub(crate) account: String,
    pub(crate) policy: AttachmentDownloadPolicy,
}

/// Resolves when the one before is over, however it ended.
type Tail = oneshot::Receiver<()>;

struct Control<R> {
    client: Option<Arc<R>>,
    /// Whether everything was carried out for the client. What failed is done again when the app is in front again.
    reconciled: bool,
    revision: u64,
    epoch: u64,
    revocations: Option<Tail>,
    policies: Option<Tail>,
}

pub(crate) struct Bridge<R> {
    control: Mutex<Control<R>>,
    permission: Box<dyn Fn(&str) -> Permission + Send + Sync>,
    applied: Box<dyn Fn() + Send + Sync>,
}

/// One change, from when it was asked for.
struct Change<R> {
    client: Arc<R>,
    revision: u64,
    epoch: u64,
    limits: Option<Limits>,
}

impl<R: PolicyRuntime> Bridge<R> {
    pub(crate) fn new(
        permission: impl Fn(&str) -> Permission + Send + Sync + 'static,
        applied: impl Fn() + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            control: Mutex::new(Control {
                client: None,
                reconciled: false,
                revision: 0,
                epoch: 0,
                revocations: None,
                policies: None,
            }),
            permission: Box::new(permission),
            applied: Box::new(applied),
        })
    }

    fn control(&self) -> MutexGuard<'_, Control<R>> {
        self.control.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A runtime started.
    pub(crate) fn attach(
        self: &Arc<Self>,
        client: Arc<R>,
    ) -> impl Future<Output = Result<(), Stopped>> + use<R> {
        {
            let mut control = self.control();
            control.client = Some(client);
            control.reconciled = false;
        }
        self.synchronize(None)
    }

    /// The runtime is closing: nothing more is asked of it.
    pub(crate) fn detach(&self) {
        let mut control = self.control();
        control.client = None;
        control.reconciled = false;
        control.revision += 1;
        control.epoch += 1;
        control.revocations = None;
        control.policies = None;
    }

    pub(crate) fn is_attached(&self) -> bool {
        self.control().client.is_some()
    }

    pub(crate) fn is_reconciled(&self) -> bool {
        let control = self.control();
        control.client.is_some() && control.reconciled
    }

    /// A network, a preference or the accounts changed. It counts from the call on: awaiting it is only for the outcome.
    pub(crate) fn synchronize(
        self: &Arc<Self>,
        limits: Option<Limits>,
    ) -> impl Future<Output = Result<(), Stopped>> + use<R> {
        let task = self.schedule(limits);
        async move {
            match task {
                Some(task) => task.await.unwrap_or(Err(Stopped::Superseded)),
                None => Err(Stopped::Failed(unavailable())),
            }
        }
    }

    fn schedule(
        self: &Arc<Self>,
        limits: Option<Limits>,
    ) -> Option<tauri::async_runtime::JoinHandle<Result<(), Stopped>>> {
        let mut control = self.control();
        let client = control.client.clone()?;
        control.revision += 1;
        control.reconciled = false;
        let change = Change {
            client,
            revision: control.revision,
            epoch: control.epoch,
            limits,
        };
        let (revoked, revocation) = oneshot::channel();
        let (applied, application) = oneshot::channel();
        let revocation_before = control.revocations.replace(revocation);
        let policy_before = control.policies.replace(application);
        let bridge = self.clone();
        Some(tauri::async_runtime::spawn(async move {
            over(revocation_before).await;
            let generations = bridge.revoke(&change).await;
            drop::<oneshot::Sender<()>>(revoked);
            // What is written keeps its order, while what is revoked does not wait for it.
            over(policy_before).await;
            let outcome = match generations {
                Ok(generations) => bridge.apply(&change, generations).await,
                Err(stopped) => Err(stopped),
            };
            drop::<oneshot::Sender<()>>(applied);
            outcome
        }))
    }

    async fn revoke(&self, change: &Change<R>) -> Result<Vec<(PolicyAccount, String)>, Stopped> {
        self.check(change)?;
        let mut generations = Vec::new();
        for account in change.client.accounts().await? {
            if account.signed_out {
                continue;
            }
            self.check(change)?;
            match change.client.begin_update(&account.account_id_hex).await {
                Ok(generation) => generations.push((account, generation)),
                Err(OpenError::Command(CommandError::AttachmentAccountSignedOut)) => {}
                Err(error) => return Err(error.into()),
            }
        }
        Ok(generations)
    }

    async fn apply(
        &self,
        change: &Change<R>,
        generations: Vec<(PolicyAccount, String)>,
    ) -> Result<(), Stopped> {
        self.check(change)?;
        let client = &change.client;
        let mut applied_limits = false;
        let mut applied_permission = false;
        let mut all = true;
        for (account, generation) in generations {
            self.check(change)?;
            let id = &account.account_id_hex;
            // An account whose setup is not finished keeps its policy, and is granted nothing until it is.
            match client.onboarding_ready(id).await {
                Ok(ready) if ready.unwrap_or(true) => {}
                Ok(_) => continue,
                Err(_) => {
                    all = false;
                    continue;
                }
            }
            if !self.is_current(change) {
                return superseded(change);
            }
            let old = client.policy(id).await?;
            let (policy, applies) = policy_for(&old, &account, change.limits.as_ref());
            applied_limits |= applies;
            if !self.is_current(change) {
                return superseded(change);
            }
            if policy != old {
                client.set_policy(id, policy).await?;
            }
            if !self.is_current(change) {
                continue;
            }
            // A generation that is stale by now is used up all the same; this change asks for no other.
            let granted = client.grant(id, generation, (self.permission)(id)).await?;
            all &= granted;
            applied_permission |= granted;
        }
        if applied_permission && self.is_current(change) {
            (self.applied)();
        }
        if change.limits.is_some() && !applied_limits {
            return Err(Stopped::Unavailable);
        }
        let mut control = self.control();
        if all && control.revision == change.revision && control.client.is_some() {
            control.reconciled = true;
        }
        Ok(())
    }

    fn check(&self, change: &Change<R>) -> Result<(), Stopped> {
        if self.control().epoch == change.epoch {
            Ok(())
        } else {
            Err(Stopped::Superseded)
        }
    }

    fn is_current(&self, change: &Change<R>) -> bool {
        let control = self.control();
        control.revision == change.revision
            && control
                .client
                .as_ref()
                .is_some_and(|client| Arc::ptr_eq(client, &change.client))
    }
}

/// New limits that were not saved are never reported as saved. Anything else just stops.
fn superseded<R>(change: &Change<R>) -> Result<(), Stopped> {
    if change.limits.is_some() {
        Err(Stopped::Superseded)
    } else {
        Ok(())
    }
}

/// The policy to store for an account, and whether the limits are its.
fn policy_for(
    current: &AttachmentDownloadPolicy,
    account: &PolicyAccount,
    limits: Option<&Limits>,
) -> (AttachmentDownloadPolicy, bool) {
    let limits = limits.filter(|limits| {
        limits.account == account.account_id_hex || limits.account == account.label
    });
    let policy = limits.map_or(current, |limits| &limits.policy);
    let policy = AttachmentDownloadPolicy {
        automatic: true,
        ..policy.clone()
    };
    (policy, limits.is_some())
}

async fn over(tail: Option<Tail>) {
    if let Some(tail) = tail {
        // It is over when its sender is dropped.
        let _ = tail.await;
    }
}

fn unavailable() -> OpenError {
    RuntimeError::new(RuntimeErrorCode::RuntimeUnavailable).into()
}

/// One generation of the app's runtime. Every call takes a lease, so none reaches a runtime that is closing, or another.
pub(crate) struct LiveRuntime {
    owner: AppRuntime,
    generation: u32,
}

impl LiveRuntime {
    pub(crate) fn new(owner: AppRuntime, generation: u32) -> Self {
        Self { owner, generation }
    }

    fn lease(&self) -> Result<RuntimeLease<OpenRuntime>, OpenError> {
        let lease = self.owner.lease()?;
        if self.owner.state().generation == self.generation {
            Ok(lease)
        } else {
            Err(unavailable())
        }
    }

    async fn local<T: Send + 'static>(
        &self,
        read: impl FnOnce(&OpenRuntime) -> Result<T, CommandError> + Send + 'static,
    ) -> Result<T, OpenError> {
        let lease = self.lease()?;
        let open = OpenRuntime::clone(&lease);
        let answer = crate::accounts::blocking(move || read(&open)).await;
        drop(lease);
        Ok(answer?)
    }
}

impl PolicyRuntime for LiveRuntime {
    async fn accounts(&self) -> Result<Vec<PolicyAccount>, OpenError> {
        self.local(|open| {
            let accounts = open.runtime.accounts().managed_accounts()?;
            Ok(accounts
                .into_iter()
                .map(|account| PolicyAccount {
                    account_id_hex: account.account_id_hex,
                    label: account.label,
                    signed_out: account.signed_out,
                })
                .collect())
        })
        .await
    }

    async fn onboarding_ready(&self, account_id_hex: &str) -> Result<Option<bool>, OpenError> {
        let account = account_id_hex.to_owned();
        self.local(move |open| {
            let snapshot = open.runtime.account_setup().onboarding_snapshot(&account)?;
            Ok(snapshot.map(|snapshot| snapshot.ready))
        })
        .await
    }

    async fn begin_update(&self, account_id_hex: &str) -> Result<String, OpenError> {
        let lease = self.lease()?;
        let begun = lease
            .runtime
            .begin_attachment_permission_update(account_id_hex);
        Ok(begun.await?)
    }

    async fn policy(&self, account_id_hex: &str) -> Result<AttachmentDownloadPolicy, OpenError> {
        let lease = self.lease()?;
        let policy = lease.runtime.attachment_download_policy(account_id_hex);
        Ok(policy.await?.into())
    }

    async fn set_policy(
        &self,
        account_id_hex: &str,
        policy: AttachmentDownloadPolicy,
    ) -> Result<(), OpenError> {
        let lease = self.lease()?;
        let set = lease
            .runtime
            .set_attachment_download_policy(account_id_hex, policy.into());
        Ok(set.await?)
    }

    async fn grant(
        &self,
        account_id_hex: &str,
        generation: String,
        permission: Permission,
    ) -> Result<bool, OpenError> {
        let lease = self.lease()?;
        let granted = lease.runtime.set_attachment_automatic_permission(
            account_id_hex,
            generation,
            permission.into(),
        );
        Ok(granted.await?)
    }
}

/// The area's state.
pub struct AttachmentPolicy {
    pub(crate) auto_download: Arc<AutoDownload>,
    pub(crate) bridge: Arc<Bridge<LiveRuntime>>,
}

impl AttachmentPolicy {
    pub(crate) fn new(
        auto_download: AutoDownload,
        applied: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        let auto_download = Arc::new(auto_download);
        let permissions = auto_download.clone();
        Self {
            bridge: Bridge::new(move |account| permissions.permission(account), applied),
            auto_download,
        }
    }

    /// Nobody waits for the outcome: what fails is done again later.
    pub(crate) fn changed(&self) {
        drop(self.bridge.synchronize(None));
    }
}

/// Puts the area's state in the app's hands, and follows the runtime and the accounts. The runtime has to be there.
pub(crate) fn launch(app: &AppHandle) {
    let file = app.path().app_data_dir().ok().map(|dir| dir.join(FILE));
    let handle = app.clone();
    app.manage(AttachmentPolicy::new(AutoDownload::open(file), move || {
        // The only failure is a window that is closing, which needs no event.
        let _ = AttachmentPermissionChanged {}.emit(&handle);
    }));
    let owner = app.state::<AppRuntime>().inner().clone();
    let bridge = app.state::<AttachmentPolicy>().bridge.clone();
    tauri::async_runtime::spawn(follow(owner, bridge));
    let handle = app.clone();
    AccountsChanged::listen(app, move |_| handle.state::<AttachmentPolicy>().changed());
    let handle = app.clone();
    AppFocusChanged::listen(app, move |event| {
        let policy = handle.state::<AttachmentPolicy>();
        if event.payload.focused && !policy.bridge.is_reconciled() {
            policy.changed();
        }
    });
}

/// Attaches the bridge while the runtime runs.
pub(crate) async fn follow(owner: AppRuntime, bridge: Arc<Bridge<LiveRuntime>>) {
    let mut states = owner.subscribe();
    let mut attached = None;
    loop {
        let state = *states.borrow_and_update();
        if state.phase != RuntimePhase::Running {
            attached = None;
            if bridge.is_attached() {
                bridge.detach();
            }
        } else if attached != Some(state.generation) {
            if bridge.is_attached() {
                bridge.detach();
            }
            attached = Some(state.generation);
            let client = LiveRuntime::new(owner.clone(), state.generation);
            drop(bridge.attach(Arc::new(client)));
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
