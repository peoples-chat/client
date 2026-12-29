// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppState+NotificationActions.swift (reply and mark as
// read against the live runtime, or a frozen one while the app's is suspended)
//! An action of a notification, carried out: on which runtime, within which time, and what the phone and the user are
//! told afterwards. What an action is and what it does with MDK is `notify::actions`.

use std::{
    future::Future,
    sync::{Arc, atomic::AtomicBool},
    time::{Duration, Instant},
};

use super::{LocalNotifications, NotificationProblemKind, now_ms};
use crate::{
    executor,
    ids::{group_id_from_hex, optional_message_id_hex},
    notify::{
        actions::{
            ACTION_DEADLINE, ActionRuntime, FailureSurface, Operation, Performed,
            effective_deadline, finish, perform, within_deadline,
        },
        wake::StorageReads,
    },
    ports::notifier::ActionContext,
    runtime::{AppRuntime, MarmotHost, OpenRuntime, RuntimeHost, RuntimeLease},
};

/// Carries out one action of a notification, after those before it, and gives the system its time back.
pub(super) async fn act(
    notifications: LocalNotifications,
    owner: AppRuntime,
    id: String,
    operation: Option<Operation>,
    context: ActionContext,
    background_time_remaining: Option<f64>,
    suspends: bool,
) {
    let mut succeeded = false;
    if let Some(operation) = operation {
        let _turn = notifications.actions.lock().await;
        // iOS closes the runtime in the background: an action then runs on a short frozen one, as White Noise's does.
        let suspended = suspends && !owner.is_wanted();
        let deadline = effective_deadline(ACTION_DEADLINE, background_time_remaining, context);
        let performed = match deadline {
            Some(deadline) => run_action(&owner, suspended, &operation, deadline).await,
            None => ActionRun::default(),
        };
        succeeded = performed.performed.succeeded;
        finish_action(&notifications, &operation, performed).await;
    }
    // An action comes from the page's phone.
    if let Some(page) = notifications.page.get() {
        page.notifier.action_done(id, succeeded).await;
    }
}

/// What an action did, and the badge a frozen runtime counted after it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ActionRun {
    pub performed: Performed,
    pub badge: Option<u64>,
}

/// The runtime an action works on.
#[allow(clippy::large_enum_variant)] // one at a time, for one action
pub enum ActionLease {
    /// The app's, which stays open while the action holds it.
    Live(RuntimeLease<OpenRuntime>),
    /// A short one on the same folder with the cursor frozen, closed after the action.
    Frozen(MarmotHost, OpenRuntime),
}

/// The app's runtime when it runs or is wanted; a frozen one beside it while it is `suspended` in the background.
pub async fn lease_for_action(owner: &AppRuntime, suspended: bool) -> Option<ActionLease> {
    if let Ok(lease) = owner.lease() {
        return Some(ActionLease::Live(lease));
    }
    if suspended {
        let host = owner.host().frozen();
        let open = host.open().await.ok()?;
        return Some(ActionLease::Frozen(host, open));
    }
    owner.lease_for_user().await.ok().map(ActionLease::Live)
}

/// Runs the operation within `deadline`, the leasing and a frozen runtime's start included. A frozen runtime is closed
/// afterwards whatever happened; its closing has the time the budget kept for it.
pub async fn run_action(
    owner: &AppRuntime,
    suspended: bool,
    operation: &Operation,
    deadline: Duration,
) -> ActionRun {
    if matches!(operation, Operation::RejectedReply { .. }) {
        return ActionRun::default();
    }
    let started = Instant::now();
    // Not cut short: a runtime half opened would keep the folder locked. A resume runs to its end anyway.
    let Some(lease) = lease_for_action(owner, suspended).await else {
        return ActionRun::default();
    };
    let left = deadline.saturating_sub(started.elapsed());
    let succeeded = Arc::new(AtomicBool::new(false));
    match lease {
        ActionLease::Live(lease) => {
            let mdk = Mdk(OpenRuntime::clone(&lease));
            let performed = within_deadline(
                left,
                succeeded.clone(),
                perform(operation, &mdk, &succeeded),
            )
            .await;
            drop(lease);
            ActionRun {
                performed,
                badge: None,
            }
        }
        ActionLease::Frozen(host, open) => {
            let mdk = Mdk(open.clone());
            let work = async {
                if host.start(&open).await.is_err() {
                    return Performed::default();
                }
                perform(operation, &mdk, &succeeded).await
            };
            let performed = within_deadline(left, succeeded.clone(), work).await;
            // Nothing follows MDK's totals while the app's runtime is closed.
            let counted = open.clone();
            let badge = executor::spawn_blocking(move || StorageReads::new(&counted).badge())
                .await
                .ok()
                .flatten();
            host.close(open).await;
            ActionRun { performed, badge }
        }
    }
}

/// Takes away what the action made read, or tells the user that it did not happen.
async fn finish_action(notifications: &LocalNotifications, operation: &Operation, run: ActionRun) {
    let route = operation.route();
    let app_active = notifications.presenter().app_active();
    let plan = finish(operation, run.performed, run.badge, app_active);
    if let Some(read) = plan.read {
        notifications.after_read(
            route.account_ref.clone(),
            route.group_id_hex.clone(),
            read.message_id_hex,
            read.still_has_unread,
        );
    }
    let Some(page) = notifications.page.get() else {
        return;
    };
    let notifier = &page.notifier;
    if let Some(count) = plan.badge {
        notifier.set_badge_count(count).await;
    }
    if let Some(id) = plan.remove_delivered {
        notifier.remove_delivered(vec![id]).await;
    }
    let Some((failure, surface)) = plan.failure else {
        return;
    };
    let now = u64::try_from(now_ms()).unwrap_or(0);
    let shown = match surface {
        FailureSurface::Toast => false,
        FailureSurface::Notification => notifier.show(failure.notification(route, now)).await,
    };
    if !shown {
        page.problem(NotificationProblemKind::from(failure));
    }
}

/// MDK's calls an action makes.
pub struct Mdk(pub OpenRuntime);

impl ActionRuntime for Mdk {
    fn send_text(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        text: String,
    ) -> impl Future<Output = Result<(), ()>> + Send {
        let open = self.0.clone();
        let account = account_ref.to_owned();
        let group = group_id_from_hex(group_id_hex);
        async move {
            let group = group.map_err(|_| ())?;
            open.runtime
                .send_tagged_text(&account, &group, text, Vec::new())
                .await
                .map(|_| ())
                .map_err(|_| ())
        }
    }

    fn initialize_read_state(
        &self,
        account_ref: &str,
        group_id_hex: &str,
    ) -> impl Future<Output = ()> + Send {
        let open = self.0.clone();
        let account = account_ref.to_owned();
        let group = normalized_group(group_id_hex);
        async move {
            let Some(group) = group else { return };
            let _ = executor::spawn_blocking(move || {
                open.runtime.initialize_chat_read_state(&account, &group)
            })
            .await;
        }
    }

    fn mark_read(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        message_id_hex: &str,
    ) -> impl Future<Output = Result<Option<bool>, ()>> + Send {
        let open = self.0.clone();
        let account = account_ref.to_owned();
        let group = normalized_group(group_id_hex);
        let message = optional_message_id_hex(Some(message_id_hex.to_owned()));
        async move {
            let group = group.ok_or(())?;
            let message = message.ok().flatten().ok_or(())?;
            let row = executor::spawn_blocking(move || {
                open.runtime
                    .mark_timeline_message_read(&account, &group, &message)
            })
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
            Ok(row.map(|row| row.has_unread))
        }
    }
}

fn normalized_group(group_id_hex: &str) -> Option<String> {
    group_id_from_hex(group_id_hex)
        .ok()
        .map(|group| hex::encode(group.as_slice()))
}
